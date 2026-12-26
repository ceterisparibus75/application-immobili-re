import type { Prisma } from "@/generated/prisma/client";
import {
  computeProposalForLeaseRecord,
  getIndicesForType,
  revisionLeaseSelect,
  type IndexCache,
} from "./rent-revision-loader";
import { checkLeaseRevisionIntegrity } from "./rent-revision-integrity";
import { computeIndexationGap, resolveApplicableIndexYear } from "./indexation-tracking";
import {
  formatIndexQuarter,
  getScheduleSituation,
  parseIndexQuarter,
  resolveCapTerritory,
} from "./rent-revision-proposal";
import { rentInForce } from "./rent-in-force";
import { roundCents } from "./invoice-rounding";
import { toParisDay, toParisDayKey } from "./paris-date";

const selection = {
  ...revisionLeaseSelect,
  leaseNumber: true,
  paymentFrequency: true,
  amendments: {
    where: { OR: [{ newRentHT: { not: null } }, { amendmentType: "RENOUVELLEMENT" }] },
    select: {
      amendmentNumber: true,
      amendmentType: true,
      effectiveDate: true,
      previousRentHT: true,
      newRentHT: true,
      createdAt: true,
    },
    orderBy: { effectiveDate: "asc" },
  },
  rentRevisions: {
    ...revisionLeaseSelect.rentRevisions,
    select: {
      ...revisionLeaseSelect.rentRevisions.select,
      referenceQuarter: true,
      referenceYear: true,
      validatedAt: true,
      indexType: true,
    },
  },
  rentSteps: { select: { startDate: true, rentHT: true } },
} satisfies Prisma.LeaseSelect;

type Lease = Prisma.LeaseGetPayload<{ select: typeof selection }>;
type DB = Prisma.TransactionClient;
const day = (date: Date | null | undefined) => (date ? toParisDayKey(date) : null);

async function auditLease(db: DB, lease: Lease, now: Date, property: boolean, indexCache: IndexCache) {
  const valid = lease.rentRevisions.filter((r) => r.status === "VALIDEE");
  const actual = rentInForce({ ...lease, rentRevisions: valid }, now);
  const today = toParisDayKey(now);
  const last = valid.find((r) => toParisDayKey(r.effectiveDate) <= today);
  const future = valid.filter((r) => toParisDayKey(r.effectiveDate) > today).at(-1);
  const indices =
    lease.indexType && lease.indexType !== "POURCENTAGE_FIXE"
      ? await getIndicesForType(db, lease.indexType, indexCache)
      : [];
  const proposal = await computeProposalForLeaseRecord(db, lease, { now, indexCache, horizonDays: 0 });
  const schedule = {
    startDate: lease.startDate,
    entryDate: lease.entryDate,
    frequencyMonths: proposal.frequencyMonths,
    revisionDateBasis: lease.revisionDateBasis,
    revisionCustomMonth: lease.revisionCustomMonth,
    revisionCustomDay: lease.revisionCustomDay,
  };
  const lastDue = getScheduleSituation(schedule, [], toParisDay(now)).dueScheduledDate;
  const amendments = lease.amendments.filter((a) => a.newRentHT !== null);
  const issues = checkLeaseRevisionIntegrity({
    ...lease,
    amendments,
    indices,
    revisions: lease.rentRevisions,
  });
  const gap = computeIndexationGap({
    ...lease,
    regime: proposal.regime,
    currentRentHT: actual,
    amendments,
    indices,
    schedule,
    proposal,
    now,
    upOnly: lease.indexationUpOnly,
    floorPct: lease.indexationFloorPct,
    capPct: lease.indexationCapPct,
    territory: resolveCapTerritory(lease.lot.building.postalCode),
  });
  const errors = new Set(issues.map((i) => i.message));
  const code = proposal.blockReason?.code;
  if (!gap.computable && gap.reason) errors.add(gap.reason);
  if (lease.indexType && !proposal.isFixedRate) {
    const initial = parseIndexQuarter(lease.initialIndexQuarter);
    const base = parseIndexQuarter(lease.baseIndexQuarter);
    const required = [initial, base];
    // Le suivi peut afficher le dernier indice connu. Le rapport chiffré exclut cette approximation.
    if (initial && lastDue)
      required.push({
        quarter: initial.quarter,
        year: resolveApplicableIndexYear(lease.indexType, initial.quarter, lastDue, indices),
      });
    for (const ref of required) {
      if (ref && !indices.some((i) => i.quarter === ref.quarter && i.year === ref.year && i.value > 0))
        errors.add(
          "Indice " +
            lease.indexType +
            " " +
            formatIndexQuarter(ref.quarter, ref.year) +
            " absent des données importées.",
        );
    }
  }
  if (
    code &&
    [
      "BASE_QUARTER_MISSING",
      "BASE_INDEX_MISSING",
      "INDEX_HISTORY_MISSING",
      "FIXED_RATE_MISSING",
      "RENT_CHANGED",
    ].includes(code)
  )
    errors.add("Données de référence à compléter ou à corriger.");
  if (code === "INDEX_NOT_PUBLISHED" && proposal.isDue)
    errors.add("Indice attendu pour l’échéance indisponible.");
  const blocked = code === "DPE_FREEZE" || code === "VARIATION_TOO_HIGH" || code === "LEASE_INACTIVE";
  const pending = proposal.pendingRevision;
  // Le moteur s’arrête avant les contrôles DPE si une proposition existe déjà.
  // Une hausse déjà validée pour plus tard ne constitue pas un potentiel supplémentaire.
  const complete =
    !errors.size && !blocked && !pending && !future && gap.computable && Number.isFinite(gap.gapAnnualHT);
  const state = errors.size
    ? "À compléter"
    : blocked
      ? "Calcul suspendu"
      : pending
        ? "Validation en attente"
        : future
          ? "Effet futur"
          : proposal.isDue
            ? "Échéance à traiter"
            : gap.gapAnnualHT
              ? "Écart à examiner"
              : "Suivi à jour";
  const notes = [...errors];
  if (pending) notes.push("Chiffrage suspendu jusqu’au traitement de la proposition en attente.");
  if (future) notes.push("Révision déjà validée, hors chiffrage jusqu’à sa prise d’effet.");
  if (blocked)
    notes.push(
      code === "DPE_FREEZE"
        ? "Blocage DPE signalé par le moteur de révision."
        : "Révision à contrôler dans le suivi des baux.",
    );
  if (proposal.coveredScheduleCount > 1)
    notes.push(proposal.coveredScheduleCount + " échéances non traitées, un seul écart annualisé.");
  if (gap.rebasedOn) notes.push("Base recalée sur un avenant en vigueur.");
  if (code === "INDEX_NOT_PUBLISHED" && !proposal.isDue)
    notes.push("L’indice de la prochaine échéance n’est pas encore disponible.");
  return {
    lease: lease.leaseNumber || "Bail sans numéro",
    asset: property ? lease.lot.building.name + " · Lot " + lease.lot.number : null,
    index: proposal.isFixedRate ? "Taux fixe" : lease.indexType,
    state,
    frequency: lease.paymentFrequency,
    actual: roundCents(actual),
    lastDue: day(lastDue),
    lastScheduled: day(last?.scheduledDate),
    lastEffective: day(last?.effectiveDate),
    lastRent: last ? roundCents(last.newRentHT) : null,
    scheduled: day(proposal.scheduledDate),
    due: proposal.isDue,
    future: day(future?.effectiveDate),
    futureRent: future?.newRentHT ?? null,
    pendingRent: pending?.newRentHT ?? null,
    expected: complete ? gap.theoreticalRentHT : null,
    annualHT: complete ? gap.gapAnnualHT : null,
    recoverableAnnualHT: complete ? gap.recoverableAnnualHT : null,
    lostAnnualHT: complete ? gap.lostAnnualHT : null,
    reference: complete ? gap.referenceLabel : null,
    incomplete: errors.size > 0,
    notes,
  };
}

export async function auditIndexations(
  db: DB,
  societyId: string,
  ids: string[],
  property: boolean,
  now: Date,
) {
  const wanted = new Set(ids);
  const leases = wanted.size
    ? await db.lease.findMany({
        where: {
          societyId,
          deletedAt: null,
          id: { in: [...wanted] },
          status: "EN_COURS",
          lot: { building: { societyId } },
          tenant: { societyId, deletedAt: null },
        },
        select: selection,
        orderBy: [{ leaseNumber: "asc" }, { id: "asc" }],
      })
    : [];
  const indexCache: IndexCache = new Map();
  const rows = [];
  let unindexed = 0;
  let active = 0;
  const today = toParisDayKey(now);
  for (const lease of leases) {
    if (
      !wanted.has(lease.id) ||
      lease.status !== "EN_COURS" ||
      lease.societyId !== societyId ||
      toParisDayKey(lease.startDate) > today ||
      (lease.exitDate && toParisDayKey(lease.exitDate) <= today)
    )
      continue;
    wanted.delete(lease.id);
    active++;
    if (!lease.indexType) {
      unindexed++;
      continue;
    }
    rows.push(await auditLease(db, lease, now, property, indexCache));
  }
  const measured = rows.filter((r) => r.annualHT !== null);
  const sum = (positive: boolean) =>
    roundCents(
      measured.reduce(
        (total, row) => total + (positive ? Math.max(0, row.annualHT!) : Math.min(0, row.annualHT!)),
        0,
      ),
    );
  const positivePart = (field: "recoverableAnnualHT" | "lostAnnualHT") =>
    measured.length ? roundCents(measured.reduce((total, row) => total + (row[field] ?? 0), 0)) : null;
  return {
    rows,
    recoverableAnnualHT: positivePart("recoverableAnnualHT"),
    lostAnnualHT: positivePart("lostAnnualHT"),
    active,
    unindexed,
    measured: measured.length,
    incomplete: rows.filter((r) => r.incomplete).length,
    due: rows.filter((r) => r.due).length,
    positive: measured.length ? sum(true) : null,
    negative: measured.length ? sum(false) : null,
    annualHT: measured.length ? roundCents(sum(true) + sum(false)) : null,
  };
}
