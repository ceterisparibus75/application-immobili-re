import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { invoiceTotalsFromLines } from "@/lib/invoice-rounding";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { filterRecipientsByPreference } from "@/lib/notification-preferences-server";
import { rentAmendmentsSelect, validatedRevisionsSelect } from "@/lib/rent-period";
import { buildRentCallLines, findBlockingRentCallForPart, rentCallHistorySelect, rentCallParts } from "@/actions/invoice-shared";
import {
  findPeriodExclusion,
  INVOICE_GENERATION_EXCLUSION_SELECT,
  invoiceGenerationExclusionWhere,
} from "@/lib/invoice-generation-exclusion";
import { RENT_CALL_GUARD_SELECT, rentCallGuardWhere } from "@/lib/rent-call-guard";

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");

  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorise" }, { status: 401 });
  }

  try {
    const results = await generateDraftInvoices();
    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
    return cronJsonResponse(
      { ...results },
      { succeeded: results.created + results.skipped + results.notified, failed: results.errors.length }
    );
  } catch (error) {
    console.error("[cron/generate-drafts]", error);
    return NextResponse.json(
      { error: "Erreur lors de la generation des brouillons" },
      { status: 500 }
    );
  }
}

/**
 * Genere automatiquement les brouillons de facture pour les echeances
 * a venir dans les 15 prochains jours.
 *
 * Pour chaque bail actif :
 * - Calcule la prochaine date d echeance
 * - Si elle est dans <= 15 jours et pas de facture existante, cree un brouillon
 *
 * A la fin, envoie un email au(x) gestionnaire(s) de chaque societe pour
 * signaler la disponibilite des brouillons a valider.
 */
async function generateDraftInvoices() {
  const now = new Date();
  const horizon = new Date(now);
  horizon.setDate(horizon.getDate() + 15);

  // Recuperer tous les baux actifs avec leurs provisions de charges
  const activeLeases = await prisma.lease.findMany({
    where: { status: "EN_COURS", isThirdPartyManaged: false, society: NOT_DEMO_SOCIETY },
    select: {
      id: true,
      societyId: true,
      tenantId: true,
      startDate: true,
      entryDate: true,
      endDate: true,
      exitDate: true,
      status: true,
      paymentFrequency: true,
      billingTerm: true,
      billingAnchorMonth: true,
      billingAnchorDay: true,
      currentRentHT: true,
      vatApplicable: true,
      vatRate: true,
      rentFreeMonths: true,
      progressiveRent: true,
      rentSteps: {
        orderBy: { position: "asc" as const },
        select: { startDate: true, endDate: true, rentHT: true },
      },
      rentRevisions: validatedRevisionsSelect,
      amendments: rentAmendmentsSelect,
      // Titulaires successifs et provisions datées (A88, A93) : la facture va
      // au titulaire de la période, provisions limitées à leurs dates d'effet.
      ...rentCallHistorySelect,
      tenantHistories: {
        orderBy: { startDate: "asc" as const },
        select: {
          tenantId: true,
          startDate: true,
          endDate: true,
          tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
        },
      },
      lot: {
        select: {
          number: true,
          building: { select: { name: true } },
        },
      },
      tenant: {
        select: {
          entityType: true,
          companyName: true,
          firstName: true,
          lastName: true,
        },
      },
    },
  });

  let created = 0;
  let skipped = 0;
  let alreadyIssued = 0;
  let excluded = 0;
  const errors: string[] = [];
  // Regroupement pour l'email récap par société
  const draftsBySociety = new Map<
    string,
    Array<{ invoiceNumber: string | null; tenantName: string; lotLabel: string; totalTTC: number; dueDate: Date }>
  >();

  for (const lease of activeLeases) {
    try {
      const billingAnchor =
        lease.billingAnchorMonth != null && lease.billingAnchorDay != null
          ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
          : null;

      // Determiner la prochaine echeance de facturation
      const nextDue = computeNextDueDate(lease.startDate, lease.paymentFrequency, now, billingAnchor);
      if (!nextDue || nextDue > horizon) {
        skipped++;
        continue;
      }

      // Calculer la periode correspondante
      const periodMonth = `${nextDue.getFullYear()}-${String(nextDue.getMonth() + 1).padStart(2, "0")}`;
      const { periodStart: cyclePeriodStart, periodEnd } = computePeriod(periodMonth, lease.paymentFrequency, billingAnchor, nextDue);

      // Un seul appel de loyer actif par bail et par période (src/lib/rent-call-guard.ts) :
      // saut silencieux, compté « déjà émis » ; un appel annulé ou neutralisé par
      // un avoir total ne bloque pas. Une part par titulaire de la période
      // facturée (A88) : sans transfert en cours de période, une seule part.
      const candidates = await prisma.invoice.findMany({
        where: rentCallGuardWhere(lease.societyId, lease.id, { from: cyclePeriodStart, to: periodEnd }),
        select: RENT_CALL_GUARD_SELECT,
      });
      const cycle = { periodStart: cyclePeriodStart, periodEnd };
      const parts = rentCallParts(lease, cyclePeriodStart, periodEnd, !!billingAnchor);
      const pending = parts.filter((part) => !findBlockingRentCallForPart(candidates ?? [], cycle, part));
      if (pending.length === 0) {
        skipped++;
        alreadyIssued++;
        continue;
      }

      // Sortie programmée (A77) : aucune facture pour une période entièrement
      // postérieure à la date de sortie ; la dernière période est proratisée
      // jusqu'à la sortie par computeProratedPeriodRent (exitDate).
      const billable = pending.filter((part) => part.prorated.occupancy.occupiedDays > 0);
      if (billable.length === 0) {
        skipped++;
        continue;
      }

      // Période « facturée ailleurs » : même prédicat que la génération manuelle (A92).
      const exclusions = await prisma.invoiceGenerationExclusion.findMany({
        where: invoiceGenerationExclusionWhere(lease.societyId, lease.id, { from: cyclePeriodStart, to: periodEnd }),
        select: INVOICE_GENERATION_EXCLUSION_SELECT,
      });
      if (findPeriodExclusion(exclusions, { leaseId: lease.id, periodStart: cyclePeriodStart, periodEnd })) {
        skipped++;
        excluded++;
        continue;
      }

      const lotLabel = lease.lot
        ? `${lease.lot.building.name} - Lot ${lease.lot.number}`
        : "Lot";

      for (const part of billable) {
        // Loyer et provisions proratisés aux jours réellement occupés (entrée /
        // sortie en cours de période, toute périodicité) : mêmes lignes que
        // l'aperçu et la génération manuelle (buildRentCallLines).
        const periodStart = part.periodStart;
        const partEnd = part.periodEnd;
        const periodLabel = periodStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

        const { lines: invoiceLines } = await buildRentCallLines({
          lease,
          prorated: part.prorated,
          periodStart: cyclePeriodStart,
          periodEnd,
          lotLabel,
          periodLabel,
          separator: "-",
          revisionsFromLease: true,
        });

        const { totalHT, totalVAT, totalTTC } = invoiceTotalsFromLines(invoiceLines);

        const dueDate = lease.billingTerm === "A_ECHOIR" ? periodStart : new Date(partEnd.getTime() + 86400000);

        const draft = await prisma.invoice.create({
          data: {
            societyId: lease.societyId,
            tenantId: part.tenantId,
            leaseId: lease.id,
            invoiceType: "APPEL_LOYER",
            status: "BROUILLON",
            issueDate: new Date(),
            dueDate,
            periodStart,
            periodEnd: partEnd,
            totalHT,
            totalVAT,
            totalTTC,
            lines: { create: invoiceLines },
          },
        });

        const holder = part.tenantId === lease.tenantId
          ? lease.tenant
          : (lease.tenantHistories ?? []).find((h) => h.tenantId === part.tenantId)?.tenant ?? lease.tenant;
        const tenantName =
          holder.entityType === "PERSONNE_MORALE"
            ? holder.companyName ?? "—"
            : `${holder.firstName ?? ""} ${holder.lastName ?? ""}`.trim() || "—";
        const list = draftsBySociety.get(lease.societyId) ?? [];
        list.push({
          invoiceNumber: draft.invoiceNumber,
          tenantName,
          lotLabel: lotLabel,
          totalTTC,
          dueDate,
        });
        draftsBySociety.set(lease.societyId, list);

        created++;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Bail ${lease.id}: ${msg}`);
    }
  }

  // Notifier les gestionnaires de chaque société ayant reçu des brouillons.
  // Les échecs d'envoi ne bloquent pas le cron : on log seulement.
  let notified = 0;
  const notifyErrors: string[] = [];
  for (const [societyId, drafts] of draftsBySociety) {
    try {
      await notifyManagersOfDrafts(societyId, drafts);
      notified++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      notifyErrors.push(`Société ${societyId}: ${msg}`);
    }
  }

  if (errors.length > 0 || notifyErrors.length > 0) {
    console.error(
      "[cron/generate-drafts]",
      `${created} brouillon(s), ${skipped} ignore(s) dont ${alreadyIssued} deja emis, ${errors.length} erreur(s), ${notified} notif(s), ${notifyErrors.length} echec(s) notif`,
      { errors, notifyErrors }
    );
  }
  return { created, skipped, alreadyIssued, excluded, notified, errors: [...errors, ...notifyErrors] };
}

async function notifyManagersOfDrafts(
  societyId: string,
  drafts: Array<{ invoiceNumber: string | null; tenantName: string; lotLabel: string; totalTTC: number; dueDate: Date }>
) {
  // Ne notifie que les gestionnaires qui n'ont PAS activé le digest quotidien
  // — sinon ils recevraient deux emails (celui-ci + le récap du matin).
  const [society, userSocieties] = await Promise.all([
    prisma.society.findUnique({ where: { id: societyId }, select: { name: true } }),
    prisma.userSociety.findMany({
      where: {
        societyId,
        role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] },
        user: { dailyDigestEnabled: false },
      },
      select: { userId: true, user: { select: { email: true, firstName: true, lastName: true } } },
    }),
  ]);
  if (!society) return;
  // Préférences (décision du 16/12/2026) : courriel « Brouillons prêts » refusable.
  const allowed = new Set(
    await filterRecipientsByPreference(userSocieties.map((us) => us.userId), "DRAFTS_READY", "email"),
  );
  const recipients = userSocieties
    .filter((us) => allowed.has(us.userId))
    .map((us) => us.user)
    .filter((u): u is { email: string; firstName: string | null; lastName: string | null } =>
      Boolean(u?.email)
    );
  if (recipients.length === 0) return;

  const { sendDraftsReadyEmail } = await import("@/lib/email");
  for (const user of recipients) {
    const recipientName = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || null;
    await sendDraftsReadyEmail({
      to: user.email,
      recipientName,
      societyName: society.name,
      societyId,
      drafts,
    });
  }
}

// Helpers - repliques des fonctions dans invoice.ts, sans dependance auth

function computeNextDueDate(
  startDate: Date,
  frequency: string,
  referenceDate: Date,
  billingAnchor?: { month: number; day: number } | null
): Date | null {
  // Les fréquences trimestrielle / semestrielle / annuelle sont alignées sur
  // le calendrier civil par computePeriod (Q1 = jan-mar, etc.). Si on partait
  // du startDate du bail, un bail démarré au milieu d'un trimestre (ex. 1er
  // février) atterrirait sur des bornes décalées (02, 05, 08, 11) et le cron
  // skiperait des périodes civiles entières. On aligne donc explicitement.
  const refYear = referenceDate.getFullYear();
  const refMonth = referenceDate.getMonth();

  let candidate: Date;
  switch (frequency) {
    case "TRIMESTRIEL": {
      const nextQuarterStartMonth = Math.floor(refMonth / 3) * 3 + 3;
      candidate = new Date(refYear + Math.floor(nextQuarterStartMonth / 12), nextQuarterStartMonth % 12, 1);
      break;
    }
    case "SEMESTRIEL": {
      const nextSemesterStartMonth = Math.floor(refMonth / 6) * 6 + 6;
      candidate = new Date(refYear + Math.floor(nextSemesterStartMonth / 12), nextSemesterStartMonth % 12, 1);
      break;
    }
    case "ANNUEL": {
      // Anchor personnalisé (ex: bail à terme échu au 1er juillet). Le cycle
      // court de (anchor+1j) à anchor de l'année suivante. La prochaine
      // "due date" = prochain jour anchor après referenceDate.
      if (billingAnchor) {
        const anchorMonth = billingAnchor.month - 1;
        const anchorDay = billingAnchor.day;
        // Tentative dans l'année courante
        const thisYearAnchor = new Date(refYear, anchorMonth, anchorDay);
        if (thisYearAnchor > referenceDate) {
          candidate = thisYearAnchor;
        } else {
          candidate = new Date(refYear + 1, anchorMonth, anchorDay);
        }
      } else {
        candidate = new Date(refYear + 1, 0, 1);
      }
      break;
    }
    case "MENSUEL":
    default: {
      const nextMonth = refMonth + 1;
      candidate = new Date(refYear + Math.floor(nextMonth / 12), nextMonth % 12, 1);
      break;
    }
  }

  // Ne jamais retourner une date antérieure au début du bail
  const startFloor = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
  if (candidate < startFloor) {
    return startFloor;
  }
  return candidate;
}

function computePeriod(
  periodMonth: string,
  frequency: string,
  billingAnchor?: { month: number; day: number } | null,
  dueDate?: Date
): { periodStart: Date; periodEnd: Date } {
  const [y, m] = periodMonth.split("-").map(Number);
  switch (frequency) {
    case "TRIMESTRIEL": {
      const q = Math.floor((m - 1) / 3);
      return { periodStart: new Date(y, q * 3, 1), periodEnd: new Date(y, q * 3 + 3, 0) };
    }
    case "SEMESTRIEL": {
      const s = Math.floor((m - 1) / 6);
      return { periodStart: new Date(y, s * 6, 1), periodEnd: new Date(y, s * 6 + 6, 0) };
    }
    case "ANNUEL": {
      // Période annuelle alignée sur un anchor contractuel (ex: terme échu
      // au 1er juillet) : la facture émise au jour anchor solde la période
      // qui s'achève la veille. Cycle : [anchor N-1, anchor N - 1 jour].
      if (billingAnchor && dueDate) {
        const periodEnd = new Date(dueDate);
        periodEnd.setDate(periodEnd.getDate() - 1);
        const periodStart = new Date(periodEnd);
        periodStart.setFullYear(periodStart.getFullYear() - 1);
        periodStart.setDate(periodStart.getDate() + 1);
        return { periodStart, periodEnd };
      }
      return { periodStart: new Date(y, 0, 1), periodEnd: new Date(y, 12, 0) };
    }
    default:
      return { periodStart: new Date(y, m - 1, 1), periodEnd: new Date(y, m, 0) };
  }
}
