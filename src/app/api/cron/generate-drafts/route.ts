import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { invoiceTotalsFromLines } from "@/lib/invoice-rounding";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { filterRecipientsByPreference } from "@/lib/notification-preferences-server";
import { leaseOccupancyStart, rentAmendmentsSelect, validatedRevisionsSelect } from "@/lib/rent-period";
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
import { addParisDays, parisToday, toParisDay } from "@/lib/paris-date";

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
/**
 * Échéances passées (décision du 16/12/2026, « Création automatique ») : pour
 * un bail SANS aucune pièce, la tâche ne remonte pas au-delà de 3 mois ; la
 * partie antérieure est signalée dans le courriel et se génère avec « Générer
 * les appels ». Un bail qui a déjà une pièce est complété depuis la période
 * qui suit sa dernière pièce, sans plafond de durée.
 */
const RETROACTIVE_MONTHS = 3;
/**
 * Garde-fou : nombre maximal de périodes examinées par bail et par passage
 * (les plus anciennes d'abord ; le passage suivant reprend après la dernière
 * pièce créée).
 */
const MAX_CYCLES_PER_LEASE = 40;

type DraftSummary = {
  invoiceNumber: string | null;
  tenantName: string;
  lotLabel: string;
  totalTTC: number;
  dueDate: Date;
  retroactive: boolean;
};
type DraftGap = { tenantName: string; lotLabel: string; from: Date; to: Date };

/**
 * Génère les brouillons d'appel de loyer (audit du 16/12/2026, A516 à A520 ;
 * décision du 16/12/2026 « Création automatique » des échéances passées ;
 * relecture R12).
 *
 * Pour chaque bail actif :
 * - point de départ = lendemain de la dernière pièce du bail (tout statut), à
 *   défaut entrée dans les lieux ; pour un bail sans aucune pièce, jamais plus
 *   de 3 mois en arrière (reste signalé par le courriel) ;
 * - périodes candidates = de celle qui contient ce point de départ à celle qui
 *   contient l'horizon de 15 jours (`computePeriodContaining`) ;
 * - chaque part (titulaire, jours occupés) reçoit son échéance selon le terme
 *   (`rentCallDueDate`) ; sont créées les parts dont l'échéance est au plus tard
 *   à l'horizon, y compris déjà passée (brouillon rétroactif) ;
 * - une période qui a déjà un appel, quel que soit son statut (annulé,
 *   neutralisé), n'est jamais recréée par la tâche : réémission par « Générer
 *   les appels » ; une période « facturée ailleurs » est sautée ;
 * - lecture des appels et insertion dans une transaction sous verrou
 *   consultatif du bail (`lockLeaseRentCalls`), comme la génération manuelle.
 *
 * Les brouillons créés sont marqués « courriel à envoyer »
 * (`draftNotificationPendingAt`) ; `notifyPendingDrafts` les réserve puis
 * envoie le récapitulatif par société.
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
  let retroactive = 0;
  const errors: string[] = [];

  // Échéances passées (décision du 16/12/2026) : on ne remonte jamais avant la
  // période qui suit la dernière pièce du bail (tout statut, annulées comprises),
  // ni avant l'entrée dans les lieux ; pour un bail sans pièce, ni au-delà de 3 mois.
  const retroactiveFloor = new Date(today.getFullYear(), today.getMonth() - RETROACTIVE_MONTHS, today.getDate());
  const lastPieces = activeLeases.length > 0
    ? await prisma.invoice.groupBy({
        by: ["leaseId"],
        where: { leaseId: { in: activeLeases.map((l) => l.id) }, invoiceType: "APPEL_LOYER" },
        _max: { periodEnd: true },
      })
    : [];
  const lastPieceEnd = new Map<string, Date>();
  for (const row of lastPieces ?? []) {
    if (row.leaseId && row._max?.periodEnd) lastPieceEnd.set(row.leaseId, toParisDay(new Date(row._max.periodEnd)));
  }

  for (const lease of activeLeases) {
    try {
      const billingAnchor =
        lease.billingAnchorMonth != null && lease.billingAnchorDay != null
          ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
          : null;

      // Premier jour à couvrir : lendemain de la dernière pièce du bail (la
      // période qui la suit est toujours générée, même échue — ex. cycle annuel
      // ancré du 01/07/2026 manqué par l'ancien calcul, revue R12) ; à défaut
      // de pièce, entrée dans les lieux, jamais plus de 3 mois en arrière (la
      // partie antérieure est signalée par le courriel, `findDraftGaps`).
      const occupancyStart = leaseOccupancyStart(lease);
      const lastEnd = lastPieceEnd.get(lease.id);
      const afterLast = lastEnd ? addParisDays(lastEnd, 1) : null;
      const natural = afterLast && afterLast > occupancyStart ? afterLast : occupancyStart;
      const limited = !lastEnd && natural < retroactiveFloor;
      const coverFrom = limited ? retroactiveFloor : natural;
      if (coverFrom > horizon) {
        skipped++;
        continue;
      }

      // Périodes candidates : de celle qui contient `coverFrom` à celle qui
      // contient l'horizon (`computePeriodContaining`, cycle annuel ancré au jour près).
      const cycles: Array<{ periodStart: Date; periodEnd: Date }> = [];
      let cycle = computePeriodContaining(coverFrom, lease.paymentFrequency, billingAnchor);
      while (cycle.periodStart <= horizon && cycles.length < MAX_CYCLES_PER_LEASE) {
        cycles.push(cycle);
        cycle = computePeriodContaining(addParisDays(cycle.periodEnd, 1), lease.paymentFrequency, billingAnchor);
      }

      // Parts à créer : échéance au plus tard à l'horizon, part non antérieure à
      // `coverFrom` (et, au-delà de 3 mois, échéance non antérieure au plancher).
      // Sortie programmée (A77) : une part sans aucun jour occupé n'est jamais
      // facturée ; la dernière période est proratisée jusqu'à la sortie.
      const due: Array<{ cycle: (typeof cycles)[number]; part: RentCallPart; dueDate: Date }> = [];
      for (const c of cycles) {
        for (const part of rentCallParts(lease, c.periodStart, c.periodEnd, !!billingAnchor)) {
          if (part.prorated.occupancy.occupiedDays <= 0) continue;
          if (part.periodEnd < coverFrom) continue;
          const dueDate = rentCallDueDate(part, lease.billingTerm);
          if (dueDate > horizon) continue;
          if (limited && dueDate < retroactiveFloor) continue;
          due.push({ cycle: c, part, dueDate });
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
              // Tout appel compte, même annulé ou neutralisé (décision du 16/12/2026) :
              // la tâche ne réémet jamais une période déjà appelée.
              where: rentCallGuardWhere(lease.societyId, lease.id, { from: draft.cycle.periodStart, to: draft.cycle.periodEnd }, { anyStatus: true }),
              select: RENT_CALL_GUARD_SELECT,
            });
            candidatesByCycle.set(cycleKey, candidates ?? []);
          }
          if (findBlockingRentCallForPart(candidates ?? [], draft.cycle, draft.part, { anyStatus: true })) continue;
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
          if (draft.dueDate < today) retroactive++;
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
  return { created, retroactive, skipped, alreadyIssued, excluded, notified, errors: [...errors, ...notifyErrors] };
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
 * - sinon un récapitulatif par société. Réservation AVANT l'envoi (revue R12,
 *   modèle `reserveDailyDigest`) : mise à jour conditionnelle
 *   « marque = valeur lue → NULL » brouillon par brouillon ; seule l'exécution
 *   qui obtient la réservation annonce le brouillon (deux passages simultanés
 *   n'envoient pas deux courriels). Si un envoi est refusé (`success: false`),
 *   la marque d'origine est remise (`releaseDraftNotification`) : erreur du
 *   passage (issue partielle ou échec) et récapitulatif renvoyé au passage
 *   suivant, à tous les destinataires (décision du 16/12/2026, « Renvoyer à tous »).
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
      issueDate: true,
      leaseId: true,
      periodStart: true,
      draftNotificationPendingAt: true,
      tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
      lease: {
        select: {
          startDate: true,
          entryDate: true,
          lot: { select: { number: true, building: { select: { name: true } } } },
        },
      },
    },
  });

  const retryLimit = new Date(now.getTime() - DRAFT_NOTIFICATION_RETRY_DAYS * 86_400_000);
  /** Réserve (ou solde) un brouillon : vrai si cette exécution a retiré la marque lue. */
  const reserve = async (id: string, read: Date) => {
    const { count } = await prisma.invoice.updateMany({
      where: { id, draftNotificationPendingAt: read },
      data: { draftNotificationPendingAt: null },
    });
    return count === 1;
  };

  const bySociety = new Map<string, Array<(typeof pending)[number] & { draftNotificationPendingAt: Date }>>();
  for (const inv of pending ?? []) {
    const read = inv.draftNotificationPendingAt;
    if (!read) continue;
    if (inv.status !== "BROUILLON") {
      await reserve(inv.id, read);
      continue;
    }
    if (read < retryLimit) {
      if (await reserve(inv.id, read)) {
        notifyErrors.push(`Société ${inv.societyId}: courriel « Brouillons prêts » abandonné après ${DRAFT_NOTIFICATION_RETRY_DAYS} jours d'échecs (brouillon ${inv.id})`);
      }
      continue;
    }
    if (!(await reserve(inv.id, read))) continue; // annoncé par une exécution simultanée
    const list = bySociety.get(inv.societyId) ?? [];
    list.push({ ...inv, draftNotificationPendingAt: read });
    bySociety.set(inv.societyId, list);
  }

  const release = async (invoices: Array<{ id: string; draftNotificationPendingAt: Date }>) => {
    for (const inv of invoices) await releaseDraftNotification(inv.id, inv.draftNotificationPendingAt);
  };

  let notified = 0;
  for (const [societyId, invoices] of bySociety) {
    const drafts: DraftSummary[] = invoices.map((inv) => ({
      invoiceNumber: inv.invoiceNumber,
      tenantName: tenantDisplayName(inv.tenant),
      lotLabel: draftLotLabel(inv.lease),
      totalTTC: inv.totalTTC,
      dueDate: inv.dueDate,
      // Rétroactif : échéance déjà passée le jour de la création du brouillon.
      retroactive: toParisDay(new Date(inv.dueDate)) < toParisDay(new Date(inv.issueDate)),
    }));
    // Reprise : au moins un brouillon marqué avant ce passage (courriel précédent refusé).
    const resend = invoices.some((inv) => inv.draftNotificationPendingAt.getTime() < now.getTime());
    try {
      // Le signalement des périodes non générées ne doit jamais bloquer le courriel.
      const gaps = await findDraftGaps(invoices).catch((err) => {
        console.error("[cron/generate-drafts] périodes non générées", err);
        return [] as DraftGap[];
      });
      const result = await notifyManagersOfDrafts(societyId, drafts, gaps, resend);
      if (result.failures.length > 0) {
        await release(invoices);
        notifyErrors.push(
          `Société ${societyId}: courriel « Brouillons prêts » non envoyé à ${result.failures.length} destinataire(s) (${result.failures.join(" ; ")}) — nouvel essai au prochain passage`,
        );
        continue;
      }
      if (result.sent > 0) notified++;
    } catch (err) {
      await release(invoices);
      const msg = err instanceof Error ? err.message : String(err);
      notifyErrors.push(`Société ${societyId}: ${msg}`);
    }
  }
  return { notified, notifyErrors };
}

/** Envoi refusé : remet la marque d'origine, seulement si personne ne l'a reposée entre-temps. */
async function releaseDraftNotification(id: string, previous: Date): Promise<void> {
  await prisma.invoice.updateMany({
    where: { id, draftNotificationPendingAt: null, status: "BROUILLON" },
    data: { draftNotificationPendingAt: previous },
  });
}

function draftLotLabel(lease: { lot: { number: string; building: { name: string } } | null } | null | undefined): string {
  return lease?.lot ? `${lease.lot.building.name} - Lot ${lease.lot.number}` : "Lot";
}

/**
 * Périodes sans appel laissées à la génération manuelle (décision du
 * 16/12/2026, plafond de 3 mois) : pour chaque bail, le plus ancien brouillon
 * annoncé est comparé à ce qui le précède — pièce existante (tout statut) ou
 * période « facturée ailleurs », à défaut entrée dans les lieux. Un trou entre
 * les deux est signalé dans le courriel. Calcul sans état : il est refait à
 * chaque reprise du courriel.
 */
async function findDraftGaps(
  invoices: Array<{
    leaseId: string | null;
    periodStart: Date | null;
    tenant: Parameters<typeof tenantDisplayName>[0];
    lease: { startDate: Date; entryDate: Date | null; lot: { number: string; building: { name: string } } | null } | null;
  }>,
): Promise<DraftGap[]> {
  const earliest = new Map<string, (typeof invoices)[number]>();
  for (const inv of invoices) {
    if (!inv.leaseId || !inv.periodStart || !inv.lease) continue;
    const current = earliest.get(inv.leaseId);
    if (!current || inv.periodStart < current.periodStart!) earliest.set(inv.leaseId, inv);
  }
  if (earliest.size === 0) return [];
  const leaseIds = [...earliest.keys()];
  const [pieces, exclusions] = await Promise.all([
    prisma.invoice.findMany({
      where: { leaseId: { in: leaseIds }, invoiceType: "APPEL_LOYER", draftNotificationPendingAt: null },
      select: { leaseId: true, periodEnd: true },
    }),
    prisma.invoiceGenerationExclusion.findMany({
      where: { leaseId: { in: leaseIds } },
      select: { leaseId: true, periodEnd: true },
    }),
  ]);
  const gaps: DraftGap[] = [];
  for (const [leaseId, inv] of earliest) {
    const firstDay = toParisDay(new Date(inv.periodStart!));
    let previousEnd: Date | null = null;
    for (const row of [...(pieces ?? []), ...(exclusions ?? [])]) {
      if (row.leaseId !== leaseId || !row.periodEnd) continue;
      const end = toParisDay(new Date(row.periodEnd));
      if (end < firstDay && (!previousEnd || end > previousEnd)) previousEnd = end;
    }
    const from = previousEnd ? addParisDays(previousEnd, 1) : leaseOccupancyStart(inv.lease!);
    if (Number.isNaN(from.getTime())) continue;
    if (from < firstDay) {
      gaps.push({ tenantName: tenantDisplayName(inv.tenant), lotLabel: draftLotLabel(inv.lease), from, to: addParisDays(firstDay, -1) });
    }
  }
  return gaps;
}

/** Envoie le récapitulatif ; rend le nombre d'envois acceptés et les refus (A520). */
async function notifyManagersOfDrafts(
  societyId: string,
  drafts: DraftSummary[],
  gaps: DraftGap[] = [],
  resend = false,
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
        gaps,
        resend,
      });
      if (result?.success) sent++;
      else failures.push(result?.error ?? "envoi refusé");
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { sent, failures };
}
