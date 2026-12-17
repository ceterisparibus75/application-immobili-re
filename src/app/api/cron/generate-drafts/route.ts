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
import { lockLeaseRentCalls } from "@/lib/rent-call-guard";
import { addParisDays, parisToday, toParisDay } from "@/lib/paris-date";
import { addMonthsClamped } from "@/lib/date-months";
import { reportError } from "@/lib/non-blocking-log";
import { createHash } from "node:crypto";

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

/** Brouillon automatique supprimé par un gestionnaire, signalé une fois (décision du 16/12/2026). */
type DeletedDraft = { tenantName: string; lotLabel: string; from: Date; to: Date; deletedAt: Date };

type DraftSummary = {
  invoiceNumber: string | null;
  tenantName: string;
  lotLabel: string;
  totalTTC: number;
  dueDate: Date;
  retroactive: boolean;
};
/**
 * Période à générer à la main, signalée dans le courriel (décision du 16/12/2026,
 * relecture R13) : `sans-appel` = bail sans pièce, partie antérieure au plafond
 * de 3 mois ; `partiel` = période déjà en partie couverte par une pièce (dernière
 * pièce hors des limites de cycle, changement de périodicité…), jamais recréée
 * en entier par la tâche.
 */
type DraftGap = { tenantName: string; lotLabel: string; from: Date; to: Date; kind: "sans-appel" | "partiel" };
/** Signalements d'un bail à envoyer : clé lue (`Lease.rentCallNoticeKey`) et nouvelle clé. */
type LeaseNotice = {
  leaseId: string;
  /** Valeur lue de `Lease.rentCallNoticeKey` (réservation conditionnelle). */
  previousKey: string | null;
  key: string;
  gaps: DraftGap[];
  /** Jour Paris du premier essai d'envoi (borne de 7 jours, décision du 17/12/2026). */
  firstAttempt: Date;
};

/**
 * Signalement « à générer à la main » dont aucun envoi n'a abouti (décision du
 * 17/12/2026, « Limite de 7 jours ») : `Lease.rentCallNoticeKey` vaut
 * `attente:<AAAA-MM-JJ du premier essai>|<clé>` jusqu'à l'envoi (clé seule) ou
 * l'abandon. Aucune colonne nouvelle.
 */
const NOTICE_PENDING_PREFIX = "attente:";
/** Reprises des signalements : même borne que les brouillons (7 jours). */
const NOTICE_RETRY_DAYS = 7;

function parisDayKey(day: Date): string {
  const p = toParisDay(day);
  return `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, "0")}-${String(p.getDate()).padStart(2, "0")}`;
}

function pendingNoticeValue(firstAttempt: Date, key: string): string {
  return `${NOTICE_PENDING_PREFIX}${parisDayKey(firstAttempt)}|${key}`;
}

/** Lit `Lease.rentCallNoticeKey` : clé et, si l'envoi n'a pas abouti, jour du premier essai. */
function parseNoticeValue(stored: string | null | undefined): { key: string | null; pendingSince: Date | null } {
  if (!stored) return { key: null, pendingSince: null };
  const match = stored.match(/^attente:(\d{4})-(\d{2})-(\d{2})\|(.*)$/);
  if (!match) return { key: stored, pendingSince: null };
  return { key: match[4] ?? null, pendingSince: new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) };
}
/** Transaction de création : jusqu'à 40 brouillons (relecture R13, I7). */
const DRAFT_TRANSACTION_OPTIONS = { timeout: 60_000, maxWait: 10_000 };
/**
 * Brouillons créés au plus par bail et par transaction (relecture R14, M-4) : une
 * période partagée entre titulaires donne plusieurs brouillons, 40 périodes peuvent
 * donc en donner davantage. Au-delà, la suite est créée au passage suivant.
 */
const MAX_DRAFTS_PER_TRANSACTION = 40;

/** Jours Paris non couverts de [from, to] par des pièces (premier et dernier), ou null. */
function uncoveredRange(from: Date, to: Date, pieces: Array<{ start: Date; end: Date }>): { from: Date; to: Date } | null {
  let cursor = from;
  let first: Date | null = null;
  let last: Date | null = null;
  for (const piece of [...pieces].sort((a, b) => a.start.getTime() - b.start.getTime())) {
    if (piece.start > cursor) {
      const gapEnd = addParisDays(piece.start, -1);
      const end = gapEnd < to ? gapEnd : to;
      if (cursor <= end) {
        first ??= cursor;
        last = end;
      }
    }
    const next = addParisDays(piece.end, 1);
    if (next > cursor) cursor = next;
    if (cursor > to) break;
  }
  if (cursor <= to) {
    first ??= cursor;
    last = to;
  }
  return first && last ? { from: first, to: last } : null;
}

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
      rentCallNoticeKey: true,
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
  const notices = new Map<string, LeaseNotice[]>();

  // Échéances passées (décision du 16/12/2026) : on ne remonte jamais avant la
  // période qui suit la dernière pièce du bail (tout statut, annulées comprises)
  // ou la dernière période « facturée ailleurs », ni avant l'entrée dans les
  // lieux ; pour un bail sans pièce ni exclusion, ni au-delà de 3 mois.
  const retroactiveFloor = addMonthsClamped(today, -RETROACTIVE_MONTHS);
  const leaseIds = activeLeases.map((l) => l.id);
  // Relecture R14 (I-2) : une pièce, exclusion ou suppression tracée qui commence
  // après l'horizon (ex. appel futur annulé) n'avance pas le point de départ ; la
  // garde de chevauchement sous verrou évite tout doublon avec elle.
  const historyWindow = { periodStart: { lt: addParisDays(horizon, 1) } };
  const [lastPieces, lastExclusions, lastDeletions] = leaseIds.length > 0
    ? await Promise.all([
        prisma.invoice.groupBy({
          by: ["leaseId"],
          where: { leaseId: { in: leaseIds }, invoiceType: "APPEL_LOYER", ...historyWindow },
          _max: { periodEnd: true },
        }),
        prisma.invoiceGenerationExclusion.groupBy({
          by: ["leaseId"],
          where: { leaseId: { in: leaseIds }, ...historyWindow },
          _max: { periodEnd: true },
        }),
        // Brouillon automatique supprimé (décision du 16/12/2026, « Trace + avertissement »).
        prisma.rentCallDraftDeletion.groupBy({
          by: ["leaseId"],
          where: { leaseId: { in: leaseIds }, ...historyWindow },
          _max: { periodEnd: true },
        }),
      ])
    : [[], [], []];
  // Relecture R16 (option a) : un bail dont les SEULES pièces sont des brouillons
  // automatiques dont le courriel n'est pas encore parti garde son signalement
  // « sans appel » (recalculé chaque jour) : sinon un envoi en échec le jour des
  // premiers brouillons perdait le signalement pour toujours.
  const [allPieceCounts, pendingAutoDrafts] = leaseIds.length > 0
    ? await Promise.all([
        prisma.invoice.groupBy({
          by: ["leaseId"],
          where: { leaseId: { in: leaseIds }, invoiceType: "APPEL_LOYER", ...historyWindow },
          _count: { _all: true },
        }),
        prisma.invoice.groupBy({
          by: ["leaseId"],
          where: {
            leaseId: { in: leaseIds },
            invoiceType: "APPEL_LOYER",
            status: "BROUILLON",
            autoGeneratedAt: { not: null },
            draftNotificationPendingAt: { not: null },
            ...historyWindow,
          },
          _count: { _all: true },
          _min: { periodStart: true },
        }),
      ])
    : [[], []];
  const withOtherHistory = new Set(
    [...(lastExclusions ?? []), ...(lastDeletions ?? [])].map((row) => row.leaseId).filter((id): id is string => !!id),
  );
  const pieceCount = new Map((allPieceCounts ?? []).map((row) => [row.leaseId, row._count?._all ?? 0]));
  /** Bail → début du plus ancien brouillon automatique à annoncer, si ce sont ses seules pièces. */
  const provisionalStart = new Map<string, Date>();
  for (const row of pendingAutoDrafts ?? []) {
    if (!row.leaseId || !row._min?.periodStart || withOtherHistory.has(row.leaseId)) continue;
    if ((row._count?._all ?? 0) !== pieceCount.get(row.leaseId)) continue;
    provisionalStart.set(row.leaseId, toParisDay(new Date(row._min.periodStart)));
  }

  const historyEnd = new Map<string, Date>();
  for (const row of [...(lastPieces ?? []), ...(lastExclusions ?? []), ...(lastDeletions ?? [])]) {
    if (!row.leaseId || !row._max?.periodEnd) continue;
    const end = toParisDay(new Date(row._max.periodEnd));
    const current = historyEnd.get(row.leaseId);
    if (!current || end > current) historyEnd.set(row.leaseId, end);
  }

  for (const lease of activeLeases) {
    try {
      const billingAnchor =
        lease.billingAnchorMonth != null && lease.billingAnchorDay != null
          ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
          : null;
      const lotLabel = lease.lot
        ? `${lease.lot.building.name} - Lot ${lease.lot.number}`
        : "Lot";
      const tenantName = tenantDisplayName(lease.tenant);
      const gaps: DraftGap[] = [];
      const containing = (day: Date) => computePeriodContaining(day, lease.paymentFrequency, billingAnchor);

      // Point de départ : lendemain de la dernière pièce ou exclusion (la période
      // qui suit est toujours générée, même échue — revue R12), sans dépasser le
      // début de la période en cours (une pièce future, même annulée, ne bloque
      // pas les périodes intermédiaires — revue R13, I2 ; la garde de
      // chevauchement empêche les doublons). Sans historique : entrée dans les
      // lieux, jamais plus de 3 mois en arrière.
      const occupancyStart = leaseOccupancyStart(lease);
      const lastEnd = historyEnd.get(lease.id);
      let coverFrom: Date;
      let limited = false;
      if (lastEnd) {
        const afterLast = addParisDays(lastEnd, 1);
        const natural = afterLast > occupancyStart ? afterLast : occupancyStart;
        const current = containing(today).periodStart;
        coverFrom = natural < current ? natural : current;
      } else {
        limited = occupancyStart < retroactiveFloor;
        coverFrom = limited ? retroactiveFloor : occupancyStart;
      }

      // Périodes candidates : de celle qui contient `coverFrom` à celle qui
      // contient l'horizon (cycle annuel ancré au jour près), 40 au plus.
      const cycles: Array<{ periodStart: Date; periodEnd: Date }> = [];
      let cycle = containing(coverFrom);
      while (cycle.periodStart <= horizon && cycles.length < MAX_CYCLES_PER_LEASE) {
        cycles.push(cycle);
        cycle = containing(addParisDays(cycle.periodEnd, 1));
      }

      // Parts à créer : échéance au plus tard à l'horizon (et, pour un bail sans
      // historique entré il y a plus de 3 mois, non antérieure au plancher).
      // Sortie programmée (A77) : une part sans jour occupé n'est jamais facturée.
      const due: Array<{ cycle: (typeof cycles)[number]; part: RentCallPart; dueDate: Date }> = [];
      for (const c of cycles) {
        for (const part of rentCallParts(lease, c.periodStart, c.periodEnd, !!billingAnchor)) {
          if (part.prorated.occupancy.occupiedDays <= 0) continue;
          const dueDate = rentCallDueDate(part, lease.billingTerm);
          if (dueDate > horizon) continue;
          if (limited && dueDate < retroactiveFloor) continue;
          due.push({ cycle: c, part, dueDate });
        }
      }

      // Bail sans historique entré il y a plus de 3 mois : la partie antérieure
      // au premier appel automatique est signalée, même si aucun brouillon n'est
      // créé ce jour (ex. semestriel ou annuel à échéance lointaine — R13, I5).
      if (limited) {
        let firstAuto: Date | null = null;
        let probe = containing(retroactiveFloor);
        for (let n = 0; n < MAX_CYCLES_PER_LEASE && !firstAuto; n++) {
          for (const part of rentCallParts(lease, probe.periodStart, probe.periodEnd, !!billingAnchor)) {
            if (part.prorated.occupancy.occupiedDays <= 0) continue;
            if (rentCallDueDate(part, lease.billingTerm) < retroactiveFloor) continue;
            firstAuto = part.prorated.occupancy.occupiedStart ?? part.periodStart;
            break;
          }
          probe = containing(addParisDays(probe.periodEnd, 1));
        }
        const to = firstAuto ? addParisDays(firstAuto, -1) : null;
        if (to && to >= occupancyStart) gaps.push({ tenantName, lotLabel, from: occupancyStart, to, kind: "sans-appel" });
      } else if (provisionalStart.has(lease.id)) {
        // Seules pièces : des brouillons automatiques pas encore annoncés (R16) —
        // même signalement que le jour de leur création, de l'entrée à la veille
        // du plus ancien.
        const to = addParisDays(provisionalStart.get(lease.id)!, -1);
        if (to >= occupancyStart) gaps.push({ tenantName, lotLabel, from: occupancyStart, to, kind: "sans-appel" });
      }

      let inserted = 0;
      // Au moins une période candidate « facturée ailleurs » (compteur `excluded`).
      let anyExcluded = false;
      if (due.length > 0) {
        // Période « facturée ailleurs » : même prédicat que la génération manuelle (A92).
        const exclusions = await prisma.invoiceGenerationExclusion.findMany({
          where: invoiceGenerationExclusionWhere(lease.societyId, lease.id, {
            from: due[0]!.cycle.periodStart,
            to: due[due.length - 1]!.cycle.periodEnd,
          }),
          select: INVOICE_GENERATION_EXCLUSION_SELECT,
        });
        const toCreate = due.filter(
          ({ cycle: c }) => !findPeriodExclusion(exclusions, { leaseId: lease.id, periodStart: c.periodStart, periodEnd: c.periodEnd }),
        );
        anyExcluded = toCreate.length < due.length;

        // Lignes calculées hors transaction (calcul pur, historique déjà chargé).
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

        // A516 : verrou du bail, nouvelle lecture des pièces sous ce verrou, puis
        // insertion. Garde de la tâche (décision du 16/12/2026, relecture R13) :
        // toute pièce, quel que soit son statut, qui CHEVAUCHE les jours occupés
        // de la part la bloque ; si elle ne les couvre pas tous, la part est
        // signalée « à générer à la main » (jamais recréée en entier).
        if (drafts.length > 0) {
          inserted = await prisma.$transaction(async (tx) => {
            await lockLeaseRentCalls(tx, lease.id);
            let count = 0;
            const piecesByCycle = new Map<number, Array<{ start: Date; end: Date }>>();
            for (const draft of drafts) {
              if (count >= MAX_DRAFTS_PER_TRANSACTION) break; // suite au passage suivant (R14, M-4)
              const cycleKey = draft.cycle.periodStart.getTime();
              let pieces = piecesByCycle.get(cycleKey);
              if (!pieces) {
                const overlap = {
                  societyId: lease.societyId,
                  leaseId: lease.id,
                  periodStart: { lte: addParisDays(draft.cycle.periodEnd, 1) },
                  periodEnd: { gte: addParisDays(draft.cycle.periodStart, -1) },
                };
                const rows = await tx.invoice.findMany({
                  where: { ...overlap, invoiceType: "APPEL_LOYER" },
                  select: { periodStart: true, periodEnd: true },
                });
                // Brouillon automatique supprimé par un gestionnaire : la période
                // n'est plus recréée (décision du 16/12/2026, « Trace + avertissement »).
                const deleted = await tx.rentCallDraftDeletion.findMany({
                  where: overlap,
                  select: { periodStart: true, periodEnd: true },
                });
                pieces = [...(rows ?? []), ...(deleted ?? [])]
                  .filter((r) => r.periodStart && r.periodEnd)
                  .map((r) => ({ start: toParisDay(new Date(r.periodStart!)), end: toParisDay(new Date(r.periodEnd!)) }));
                piecesByCycle.set(cycleKey, pieces);
              }
              const occupied = draft.part.prorated.occupancy;
              const from = occupied.occupiedStart ? toParisDay(occupied.occupiedStart) : toParisDay(draft.part.periodStart);
              const to = occupied.occupiedEnd ? toParisDay(occupied.occupiedEnd) : toParisDay(draft.part.periodEnd);
              const overlapping = pieces.filter((piece) => piece.start <= to && piece.end >= from);
              if (overlapping.length > 0) {
                const hole = uncoveredRange(from, to, overlapping);
                if (hole) gaps.push({ tenantName, lotLabel, from: hole.from, to: hole.to, kind: "partiel" });
                continue;
              }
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
                  // Suppression par un gestionnaire tracée (décision du 16/12/2026).
                  autoGeneratedAt: now,
                  lines: { create: draft.lines },
                },
              });
              pieces.push({ start: toParisDay(draft.part.periodStart), end: toParisDay(draft.part.periodEnd) });
              count++;
              if (draft.dueDate < today) retroactive++;
            }
            return count;
          }, DRAFT_TRANSACTION_OPTIONS);
        }
      }

      // Signalements : au plus un envoi par bail tant qu'ils ne changent pas
      // (clé `Lease.rentCallNoticeKey`, R13 I5) ; plus rien à signaler → clé remise à NULL.
      const key = gaps.length > 0
        ? gaps.map((g) => `${g.kind}:${toParisDay(g.from).getTime()}-${toParisDay(g.to).getTime()}`).sort().join(";")
        : null;
      const previousKey = lease.rentCallNoticeKey ?? null;
      const stored = parseNoticeValue(previousKey);
      if (key && stored.key === key && stored.pendingSince) {
        if (stored.pendingSince < addParisDays(today, -NOTICE_RETRY_DAYS)) {
          // « Limite de 7 jours » (décision du 17/12/2026) : abandon signalé, la
          // période reste sans appel dans « Générer les appels ».
          const { count } = await prisma.lease.updateMany({
            where: { id: lease.id, rentCallNoticeKey: previousKey },
            data: { rentCallNoticeKey: key },
          });
          if (count === 1) {
            reportError("cron/generate-drafts.signalement-abandonne", new Error("Signalement « à générer à la main » abandonné après 7 jours d'échecs"), {
              societyId: lease.societyId,
              leaseId: lease.id,
              key,
            });
          }
        } else {
          const list = notices.get(lease.societyId) ?? [];
          list.push({ leaseId: lease.id, previousKey, key, gaps, firstAttempt: stored.pendingSince });
          notices.set(lease.societyId, list);
        }
      } else if (key && key !== previousKey) {
        const list = notices.get(lease.societyId) ?? [];
        list.push({ leaseId: lease.id, previousKey, key, gaps, firstAttempt: today });
        notices.set(lease.societyId, list);
      } else if (!key && previousKey) {
        await prisma.lease.updateMany({ where: { id: lease.id, rentCallNoticeKey: previousKey }, data: { rentCallNoticeKey: null } });
      }

      if (inserted > 0) {
        created += inserted;
      } else {
        skipped++;
        if (due.length > 0) {
          if (anyExcluded) excluded++;
          else alreadyIssued++;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Bail ${lease.id}: ${msg}`);
    }
  }

  const { notified, notifyErrors } = await notifyPendingDrafts(now, notices);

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
 * `draftNotificationPendingAt` (ceux du jour et ceux d'un envoi refusé) et les
 * signalements de baux à générer à la main (`notices`, relecture R13) :
 * - brouillon validé, annulé ou supprimé entre-temps : marque retirée, rien n'est annoncé ;
 * - marque de plus de 7 jours : abandon signalé une fois (erreur du passage), marque retirée ;
 * - sinon un récapitulatif par société, envoyé aussi sans brouillon s'il y a
 *   des signalements. Réservation AVANT l'envoi (revue R12, modèle
 *   `reserveDailyDigest`) : mise à jour conditionnelle « marque = valeur lue →
 *   NULL » par brouillon et « clé lue → nouvelle clé » par bail ; seule
 *   l'exécution qui obtient la réservation annonce. Si un envoi est refusé
 *   (`success: false`), les valeurs d'origine sont remises : erreur du passage
 *   et récapitulatif renvoyé au passage suivant, à tous les destinataires
 *   (décision du 16/12/2026, « Renvoyer à tous »).
 */
async function notifyPendingDrafts(
  now: Date,
  notices: Map<string, LeaseNotice[]> = new Map(),
): Promise<{ notified: number; notifyErrors: string[] }> {
  const notifyErrors: string[] = [];
  const today = parisToday(now);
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
      draftNotificationPendingAt: true,
      tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
      lease: { select: { lot: { select: { number: true, building: { select: { name: true } } } } } },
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

  // Brouillons automatiques supprimés (décision du 16/12/2026, « Trace +
  // avertissement ») : signalés une fois, réservés « NULL → maintenant ».
  const deletions = await prisma.rentCallDraftDeletion.findMany({
    where: { noticeSentAt: null, society: NOT_DEMO_SOCIETY },
    orderBy: { periodStart: "asc" },
    select: {
      id: true,
      societyId: true,
      tenantId: true,
      periodStart: true,
      periodEnd: true,
      deletedAt: true,
      lease: {
        select: {
          lot: { select: { number: true, building: { select: { name: true } } } },
          tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
        },
      },
    },
  });
  // Titulaire du brouillon supprimé (relecture R14, M-2), à défaut titulaire actuel du bail.
  const deletionTenantIds = [...new Set((deletions ?? []).map((x) => x.tenantId).filter((id): id is string => !!id))];
  const deletionTenants = deletionTenantIds.length > 0
    ? await prisma.tenant.findMany({
        where: { id: { in: deletionTenantIds } },
        select: { id: true, entityType: true, companyName: true, firstName: true, lastName: true },
      })
    : [];
  const deletionTenantById = new Map((deletionTenants ?? []).map((t) => [t.id, t]));
  const reservedDeletions = new Map<string, Array<(typeof deletions)[number]>>();
  const deletionRetryLimit = new Date(now.getTime() - NOTICE_RETRY_DAYS * 86_400_000);
  for (const deletion of deletions ?? []) {
    if (deletion.deletedAt < deletionRetryLimit) {
      // « Limite de 7 jours » (décision du 17/12/2026) : plus de reprise sept jours
      // après la suppression ; la trace reste (période jamais recréée).
      const { count } = await prisma.rentCallDraftDeletion.updateMany({
        where: { id: deletion.id, noticeSentAt: null },
        data: { noticeSentAt: now },
      });
      if (count === 1) {
        notifyErrors.push(`Société ${deletion.societyId}: signalement « À vérifier » abandonné après ${NOTICE_RETRY_DAYS} jours d'échecs (suppression ${deletion.id})`);
        reportError("cron/generate-drafts.signalement-abandonne", new Error("Signalement « À vérifier » abandonné après 7 jours d'échecs"), {
          societyId: deletion.societyId,
          deletionId: deletion.id,
        });
      }
      continue;
    }
    const { count } = await prisma.rentCallDraftDeletion.updateMany({
      where: { id: deletion.id, noticeSentAt: null },
      data: { noticeSentAt: now },
    });
    if (count !== 1) continue; // signalé par une exécution simultanée
    const kept = reservedDeletions.get(deletion.societyId) ?? [];
    kept.push(deletion);
    reservedDeletions.set(deletion.societyId, kept);
  }

  // Signalements : réservation par bail (clé lue → nouvelle clé).
  const reservedNotices = new Map<string, LeaseNotice[]>();
  for (const [societyId, list] of notices) {
    for (const notice of list) {
      const { count } = await prisma.lease.updateMany({
        where: { id: notice.leaseId, rentCallNoticeKey: notice.previousKey },
        data: { rentCallNoticeKey: notice.key },
      });
      if (count !== 1) continue;
      const kept = reservedNotices.get(societyId) ?? [];
      kept.push(notice);
      reservedNotices.set(societyId, kept);
    }
  }

  const release = async (
    invoices: Array<{ id: string; draftNotificationPendingAt: Date }>,
    leaseNotices: LeaseNotice[],
    deletionIds: string[] = [],
  ) => {
    for (const inv of invoices) await releaseDraftNotification(inv.id, inv.draftNotificationPendingAt);
    if (deletionIds.length > 0) {
      await prisma.rentCallDraftDeletion.updateMany({
        where: { id: { in: deletionIds }, noticeSentAt: now },
        data: { noticeSentAt: null },
      });
    }
    for (const notice of leaseNotices) {
      await prisma.lease.updateMany({
        where: { id: notice.leaseId, rentCallNoticeKey: notice.key },
        data: { rentCallNoticeKey: pendingNoticeValue(notice.firstAttempt, notice.key) },
      });
    }
  };

  let notified = 0;
  for (const societyId of new Set([...bySociety.keys(), ...reservedNotices.keys(), ...reservedDeletions.keys()])) {
    const invoices = bySociety.get(societyId) ?? [];
    const leaseNotices = reservedNotices.get(societyId) ?? [];
    const societyDeletions = reservedDeletions.get(societyId) ?? [];
    const deletionIds = societyDeletions.map((x) => x.id);
    const deleted: DeletedDraft[] = societyDeletions.map((x) => ({
      tenantName: tenantDisplayName((x.tenantId ? deletionTenantById.get(x.tenantId) : undefined) ?? x.lease?.tenant),
      lotLabel: draftLotLabel(x.lease),
      from: x.periodStart,
      to: x.periodEnd,
      deletedAt: x.deletedAt,
    }));
    const drafts: DraftSummary[] = invoices.map((inv) => ({
      invoiceNumber: inv.invoiceNumber,
      tenantName: tenantDisplayName(inv.tenant),
      lotLabel: draftLotLabel(inv.lease),
      totalTTC: inv.totalTTC,
      dueDate: inv.dueDate,
      // Rétroactif : échéance déjà passée le jour de la création du brouillon.
      retroactive: toParisDay(new Date(inv.dueDate)) < toParisDay(new Date(inv.issueDate)),
    }));
    // Reprise : un brouillon marqué un jour précédent (un passage antérieur a
    // tenté l'envoi) — jamais pour un passage simultané du même jour (R13, M6).
    const resend = invoices.some((inv) => toParisDay(inv.draftNotificationPendingAt) < today);
    const gaps = leaseNotices.flatMap((n) => n.gaps);
    try {
      // Clé d'idempotence Resend (R16) : société, jour, contenu (brouillons,
      // signalements) — complétée par le destinataire dans notifyManagersOfDrafts.
      const contentKey = [
        societyId,
        parisDayKey(now),
        invoices.map((inv) => inv.id).sort().join(","),
        leaseNotices.map((n) => `${n.leaseId}=${n.key}`).sort().join(","),
        [...deletionIds].sort().join(","),
      ].join("|");
      const result = await notifyManagersOfDrafts(societyId, drafts, gaps, resend, deleted, contentKey);
      // Relecture R15 : chaque partie est jugée sur ses propres destinataires (un échec
      // ne remet plus toute la société en file, chaque jour, sans fin).
      // - Brouillons : remis en file seulement si un destinataire des brouillons n'a
      //   pas été joint (« Renvoyer à tous » les brouillons, décision du 16/12/2026).
      // - Signalements : « Fait si un l'a reçu » (décision du 17/12/2026) — envoyés dès
      //   qu'un destinataire au moins a accepté l'envoi ; celui dont l'envoi a échoué ne
      //   les reçoit pas. Remis en file seulement si personne ne les a reçus, y compris
      //   quand personne ne peut les recevoir (R14, I-1 : rien n'est consommé).
      const hasSignals = leaseNotices.length > 0 || deletionIds.length > 0;
      const signalsToRetry = hasSignals && result.signalsDelivered === 0;
      // Signalements non reçus : les brouillons du passage restent aussi en attente
      // (R16) — le signalement « sans appel » d'un bail dont les seules pièces sont
      // ces brouillons est recalculé tant qu'ils ne sont pas annoncés (borne : 7 jours).
      const draftsToRetry = result.draftFailures > 0 || signalsToRetry;
      if (draftsToRetry || signalsToRetry) {
        await release(draftsToRetry ? invoices : [], signalsToRetry ? leaseNotices : [], signalsToRetry ? deletionIds : []);
      }
      if (result.sent > 0) notified++; // réussite partielle comprise (R16)
      if (result.failures.length > 0) {
        const retried = [draftsToRetry && invoices.length > 0 ? "brouillons" : null, signalsToRetry ? "signalements" : null].filter(Boolean);
        notifyErrors.push(
          `Société ${societyId}: courriel « Brouillons prêts » non envoyé à ${result.failures.length} destinataire(s) (${result.failures.join(" ; ")}) — ${
            retried.length > 0
              ? `nouvel essai au prochain passage (${retried.join(" et ")}, ${NOTICE_RETRY_DAYS} jours au plus)`
              : `signalements reçus par ${result.signalsDelivered} autre(s) destinataire(s), pas de nouvel essai`
          }`,
        );
      }
    } catch (err) {
      await release(invoices, leaseNotices, deletionIds);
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
 * Envoie le récapitulatif ; rend le nombre d'envois acceptés, les refus (A520) et le
 * nombre de personnes qui peuvent recevoir les signalements.
 *
 * Destinataires (décision de l'utilisateur du 17/12/2026, « À tous ») :
 * - partie brouillons : gestionnaires et administrateurs SANS résumé quotidien (le
 *   résumé du matin leur montre déjà les brouillons) ;
 * - signalements (« à générer à la main », « À vérifier ») : TOUS les gestionnaires et
 *   administrateurs, résumé quotidien compris ;
 * - dans les deux cas, sauf refus du courriel `DRAFTS_READY` dans les préférences.
 * Un courriel par personne et par société à chaque passage : brouillons + signalements
 * pour ceux qui reçoivent les brouillons, signalements seuls pour les autres. Comptes
 * désactivés (`User.isActive = false`) exclus (relecture R15).
 */
async function notifyManagersOfDrafts(
  societyId: string,
  drafts: DraftSummary[],
  gaps: DraftGap[] = [],
  resend = false,
  deleted: DeletedDraft[] = [],
  contentKey = "",
): Promise<{ sent: number; failures: string[]; recipients: number; draftFailures: number; signalsDelivered: number }> {
  const none = { sent: 0, failures: [] as string[], draftFailures: 0, signalsDelivered: 0 };
  const [society, userSocieties] = await Promise.all([
    prisma.society.findUnique({ where: { id: societyId }, select: { name: true } }),
    prisma.userSociety.findMany({
      where: {
        societyId,
        role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] },
        user: { isActive: true },
      },
      select: {
        userId: true,
        user: { select: { email: true, firstName: true, lastName: true, dailyDigestEnabled: true } },
      },
    }),
  ]);
  if (!society) return { ...none, recipients: 0 };
  // Préférences (décision du 16/12/2026) : courriel « Brouillons prêts » refusable.
  const allowed = new Set(
    await filterRecipientsByPreference((userSocieties ?? []).map((us) => us.userId), "DRAFTS_READY", "email"),
  );
  const people = (userSocieties ?? [])
    .filter((us) => allowed.has(us.userId))
    .map((us) => us.user)
    .filter((u): u is { email: string; firstName: string | null; lastName: string | null; dailyDigestEnabled: boolean } =>
      Boolean(u?.email)
    );
  const hasSignals = gaps.length > 0 || deleted.length > 0;
  const plan = people
    .map((user) => ({ user, withDrafts: !user.dailyDigestEnabled && drafts.length > 0 }))
    .filter((entry) => entry.withDrafts || hasSignals);
  const signalRecipients = hasSignals ? people.length : 0;
  if (plan.length === 0) return { ...none, recipients: signalRecipients };

  const { sendDraftsReadyEmail } = await import("@/lib/email");
  let sent = 0;
  let draftFailures = 0;
  let signalsDelivered = 0;
  const failures: string[] = [];
  for (const { user, withDrafts } of plan) {
    const fail = (reason: string) => {
      failures.push(reason);
      if (withDrafts) draftFailures++;
    };
    const recipientName = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || null;
    try {
      const result = await sendDraftsReadyEmail({
        to: user.email,
        recipientName,
        societyName: society.name,
        societyId,
        drafts: withDrafts ? drafts : [],
        gaps,
        resend: withDrafts && resend,
        deleted,
        // Un nouvel essai le même jour (fonction interrompue puis relancée) ne double pas le courriel.
        idempotencyKey: contentKey
          ? `mygestia-brouillons-${createHash("sha256").update(`${contentKey}|${withDrafts ? "b" : "s"}|${user.email}`).digest("hex").slice(0, 48)}`
          : undefined,
      });
      if (result?.success) {
        sent++;
        if (hasSignals) signalsDelivered++;
      } else fail(result?.error ?? "envoi refusé");
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  }
  return { sent, failures, recipients: signalRecipients, draftFailures, signalsDelivered };
}
