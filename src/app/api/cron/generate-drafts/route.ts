import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { invoiceTotalsFromLines } from "@/lib/invoice-rounding";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { filterRecipientsByPreference } from "@/lib/notification-preferences-server";
import { rentAmendmentsSelect, validatedRevisionsSelect } from "@/lib/rent-period";
import {
  buildRentCallLines,
  computePeriodContaining,
  findBlockingRentCallForPart,
  rentCallDueDate,
  rentCallHistorySelect,
  rentCallParts,
  type InvoicePreviewLine,
  type RentCallPart,
} from "@/actions/invoice-shared";
import {
  findPeriodExclusion,
  INVOICE_GENERATION_EXCLUSION_SELECT,
  invoiceGenerationExclusionWhere,
} from "@/lib/invoice-generation-exclusion";
import { lockLeaseRentCalls, RENT_CALL_GUARD_SELECT, rentCallGuardWhere, type RentCallGuardRow } from "@/lib/rent-call-guard";
import { addParisDays, parisToday } from "@/lib/paris-date";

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

/** Fenêtre de génération : échéances des 15 prochains jours (jours Paris, bornes incluses). */
const DRAFT_HORIZON_DAYS = 15;
/** Reprise du courriel « Brouillons prêts » en échec : abandon au-delà de 7 jours (A520). */
const DRAFT_NOTIFICATION_RETRY_DAYS = 7;

type DraftSummary = { invoiceNumber: string | null; tenantName: string; lotLabel: string; totalTTC: number; dueDate: Date };

/**
 * Génère les brouillons d'appel de loyer dont l'échéance tombe dans les 15
 * prochains jours (audit du 16/12/2026, A516 à A520).
 *
 * Pour chaque bail actif :
 * - périodes candidates = celle qui contient aujourd'hui et celle qui contient
 *   l'horizon (`computePeriodContaining`, cycle annuel ancré au jour près) ;
 * - chaque part (titulaire de la période, jours occupés) reçoit son échéance
 *   selon le terme (`rentCallDueDate`) : à échoir = premier jour facturé, jamais
 *   avant l'entrée ; échu = lendemain de la fin de période ;
 * - seules les parts dont l'échéance est comprise entre aujourd'hui et
 *   l'horizon sont créées. Une échéance déjà passée n'est jamais générée
 *   automatiquement (période partielle d'un bail saisi après coup : génération
 *   manuelle) ;
 * - lecture des appels existants et insertion dans une transaction sous verrou
 *   consultatif du bail (`lockLeaseRentCalls`) : deux passages simultanés ne
 *   créent qu'un brouillon.
 *
 * Les brouillons créés sont marqués « courriel à envoyer »
 * (`draftNotificationPendingAt`) ; `notifyPendingDrafts` envoie ensuite le
 * récapitulatif par société et ne retire la marque qu'après un envoi accepté.
 */
async function generateDraftInvoices() {
  const now = new Date();
  const today = parisToday(now);
  const horizon = addParisDays(today, DRAFT_HORIZON_DAYS);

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

  for (const lease of activeLeases) {
    try {
      const billingAnchor =
        lease.billingAnchorMonth != null && lease.billingAnchorDay != null
          ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
          : null;

      // Périodes candidates : celle d'aujourd'hui et celle de l'horizon (une
      // période dure au moins un mois, l'horizon 15 jours : rien entre les deux).
      const cycles: Array<{ periodStart: Date; periodEnd: Date }> = [];
      for (const day of [today, horizon]) {
        const cycle = computePeriodContaining(day, lease.paymentFrequency, billingAnchor);
        if (!cycles.some((c) => c.periodStart.getTime() === cycle.periodStart.getTime())) cycles.push(cycle);
      }

      // Parts dont l'échéance tombe dans la fenêtre. Sortie programmée (A77) :
      // une part sans aucun jour occupé n'est jamais facturée ; la dernière
      // période est proratisée jusqu'à la sortie (computeProratedPeriodRent).
      const due: Array<{ cycle: (typeof cycles)[number]; part: RentCallPart; dueDate: Date }> = [];
      for (const cycle of cycles) {
        for (const part of rentCallParts(lease, cycle.periodStart, cycle.periodEnd, !!billingAnchor)) {
          if (part.prorated.occupancy.occupiedDays <= 0) continue;
          const dueDate = rentCallDueDate(part, lease.billingTerm);
          if (dueDate >= today && dueDate <= horizon) due.push({ cycle, part, dueDate });
        }
      }
      if (due.length === 0) {
        skipped++;
        continue;
      }

      // Période « facturée ailleurs » : même prédicat que la génération manuelle (A92).
      const exclusions = await prisma.invoiceGenerationExclusion.findMany({
        where: invoiceGenerationExclusionWhere(lease.societyId, lease.id, {
          from: due[0]!.cycle.periodStart,
          to: due[due.length - 1]!.cycle.periodEnd,
        }),
        select: INVOICE_GENERATION_EXCLUSION_SELECT,
      });
      const toCreate = due.filter(
        ({ cycle }) => !findPeriodExclusion(exclusions, { leaseId: lease.id, periodStart: cycle.periodStart, periodEnd: cycle.periodEnd }),
      );
      if (toCreate.length === 0) {
        skipped++;
        excluded++;
        continue;
      }

      const lotLabel = lease.lot
        ? `${lease.lot.building.name} - Lot ${lease.lot.number}`
        : "Lot";

      // Lignes calculées hors transaction (calcul pur, historique déjà chargé) :
      // loyer et provisions proratisés aux jours réellement occupés, mêmes
      // lignes que l'aperçu et la génération manuelle (buildRentCallLines).
      const drafts: Array<(typeof toCreate)[number] & { lines: InvoicePreviewLine[] }> = [];
      for (const item of toCreate) {
        const periodLabel = item.part.periodStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
        const { lines } = await buildRentCallLines({
          lease,
          prorated: item.part.prorated,
          periodStart: item.cycle.periodStart,
          periodEnd: item.cycle.periodEnd,
          lotLabel,
          periodLabel,
          separator: "-",
          revisionsFromLease: true,
        });
        drafts.push({ ...item, lines });
      }

      // A516 : verrou du bail, puis nouvelle lecture des appels actifs sous ce
      // verrou, puis insertion — dans la même transaction. Un appel annulé ou
      // neutralisé par avoir ne bloque pas (réémission possible).
      const inserted = await prisma.$transaction(async (tx) => {
        await lockLeaseRentCalls(tx, lease.id);
        let count = 0;
        const candidatesByCycle = new Map<number, RentCallGuardRow[]>();
        for (const draft of drafts) {
          const cycleKey = draft.cycle.periodStart.getTime();
          let candidates = candidatesByCycle.get(cycleKey);
          if (!candidates) {
            candidates = await tx.invoice.findMany({
              where: rentCallGuardWhere(lease.societyId, lease.id, { from: draft.cycle.periodStart, to: draft.cycle.periodEnd }),
              select: RENT_CALL_GUARD_SELECT,
            });
            candidatesByCycle.set(cycleKey, candidates ?? []);
          }
          if (findBlockingRentCallForPart(candidates ?? [], draft.cycle, draft.part)) continue;
          const { totalHT, totalVAT, totalTTC } = invoiceTotalsFromLines(draft.lines);
          await tx.invoice.create({
            data: {
              societyId: lease.societyId,
              tenantId: draft.part.tenantId,
              leaseId: lease.id,
              invoiceType: "APPEL_LOYER",
              status: "BROUILLON",
              issueDate: now,
              dueDate: draft.dueDate,
              periodStart: draft.part.periodStart,
              periodEnd: draft.part.periodEnd,
              totalHT,
              totalVAT,
              totalTTC,
              // A520 : courriel « Brouillons prêts » à envoyer (retiré après envoi accepté).
              draftNotificationPendingAt: now,
              lines: { create: draft.lines },
            },
          });
          count++;
        }
        return count;
      });

      if (inserted === 0) {
        skipped++;
        alreadyIssued++;
        continue;
      }
      created += inserted;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Bail ${lease.id}: ${msg}`);
    }
  }

  const { notified, notifyErrors } = await notifyPendingDrafts(now);

  if (errors.length > 0 || notifyErrors.length > 0) {
    console.error(
      "[cron/generate-drafts]",
      `${created} brouillon(s), ${skipped} ignore(s) dont ${alreadyIssued} deja emis, ${errors.length} erreur(s), ${notified} notif(s), ${notifyErrors.length} echec(s) notif`,
      { errors, notifyErrors }
    );
  }
  return { created, skipped, alreadyIssued, excluded, notified, errors: [...errors, ...notifyErrors] };
}

function tenantDisplayName(holder: { entityType: string; companyName: string | null; firstName: string | null; lastName: string | null } | null | undefined): string {
  if (!holder) return "—";
  return holder.entityType === "PERSONNE_MORALE"
    ? holder.companyName ?? "—"
    : `${holder.firstName ?? ""} ${holder.lastName ?? ""}`.trim() || "—";
}

/**
 * Courriel « Brouillons prêts » (audit A520, 16/12/2026) : indépendant de la
 * création. Chaque passage reprend TOUS les brouillons marqués
 * `draftNotificationPendingAt` (ceux du jour et ceux d'un envoi refusé) :
 * - brouillon validé, annulé ou supprimé entre-temps : marque retirée, rien n'est annoncé ;
 * - marque de plus de 7 jours : abandon signalé une fois (erreur du passage), marque retirée ;
 * - sinon un récapitulatif par société ; la marque n'est retirée que si chaque
 *   envoi a été accepté (`success: true`). Un refus est une erreur du passage
 *   (issue partielle ou échec) et le récapitulatif repart au passage suivant,
 *   à tous les destinataires.
 */
async function notifyPendingDrafts(now: Date): Promise<{ notified: number; notifyErrors: string[] }> {
  const notifyErrors: string[] = [];
  const pending = await prisma.invoice.findMany({
    where: { draftNotificationPendingAt: { not: null }, invoiceType: "APPEL_LOYER", society: NOT_DEMO_SOCIETY },
    orderBy: { dueDate: "asc" },
    select: {
      id: true,
      societyId: true,
      status: true,
      invoiceNumber: true,
      totalTTC: true,
      dueDate: true,
      draftNotificationPendingAt: true,
      tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
      lease: { select: { lot: { select: { number: true, building: { select: { name: true } } } } } },
    },
  });

  const retryLimit = new Date(now.getTime() - DRAFT_NOTIFICATION_RETRY_DAYS * 86_400_000);
  const clear = async (ids: string[]) => {
    if (ids.length === 0) return;
    await prisma.invoice.updateMany({ where: { id: { in: ids } }, data: { draftNotificationPendingAt: null } });
  };

  const obsolete = (pending ?? []).filter((inv) => inv.status !== "BROUILLON");
  await clear(obsolete.map((inv) => inv.id));

  const bySociety = new Map<string, typeof pending>();
  for (const inv of pending ?? []) {
    if (inv.status !== "BROUILLON") continue;
    if (inv.draftNotificationPendingAt && inv.draftNotificationPendingAt < retryLimit) {
      notifyErrors.push(`Société ${inv.societyId}: courriel « Brouillons prêts » abandonné après ${DRAFT_NOTIFICATION_RETRY_DAYS} jours d'échecs (brouillon ${inv.id})`);
      await clear([inv.id]);
      continue;
    }
    const list = bySociety.get(inv.societyId) ?? [];
    list.push(inv);
    bySociety.set(inv.societyId, list);
  }

  let notified = 0;
  for (const [societyId, invoices] of bySociety) {
    const drafts: DraftSummary[] = invoices.map((inv) => ({
      invoiceNumber: inv.invoiceNumber,
      tenantName: tenantDisplayName(inv.tenant),
      lotLabel: inv.lease?.lot ? `${inv.lease.lot.building.name} - Lot ${inv.lease.lot.number}` : "Lot",
      totalTTC: inv.totalTTC,
      dueDate: inv.dueDate,
    }));
    try {
      const result = await notifyManagersOfDrafts(societyId, drafts);
      if (result.failures.length > 0) {
        notifyErrors.push(
          `Société ${societyId}: courriel « Brouillons prêts » non envoyé à ${result.failures.length} destinataire(s) (${result.failures.join(" ; ")}) — nouvel essai au prochain passage`,
        );
        continue;
      }
      await clear(invoices.map((inv) => inv.id));
      if (result.sent > 0) notified++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      notifyErrors.push(`Société ${societyId}: ${msg}`);
    }
  }
  return { notified, notifyErrors };
}

/** Envoie le récapitulatif ; rend le nombre d'envois acceptés et les refus (A520). */
async function notifyManagersOfDrafts(
  societyId: string,
  drafts: DraftSummary[]
): Promise<{ sent: number; failures: string[] }> {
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
  if (!society) return { sent: 0, failures: [] };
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
  if (recipients.length === 0) return { sent: 0, failures: [] };

  const { sendDraftsReadyEmail } = await import("@/lib/email");
  let sent = 0;
  const failures: string[] = [];
  for (const user of recipients) {
    const recipientName = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || null;
    try {
      const result = await sendDraftsReadyEmail({
        to: user.email,
        recipientName,
        societyName: society.name,
        societyId,
        drafts,
      });
      if (result?.success) sent++;
      else failures.push(result?.error ?? "envoi refusé");
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { sent, failures };
}
