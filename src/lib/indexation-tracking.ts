/**
 * Suivi de l'indexation (page /indices) — module PUR, sans accès base.
 *
 *  - `computeIndexationGap` (I8) : écart entre le loyer perçu et le loyer
 *    théorique recalculé depuis l'indice initial figé du bail, annualisé selon
 *    la périodicité de paiement, avec la part non récupérable (« perdue ») en
 *    habitation (loi 1989 : pas de rattrapage des années non réclamées).
 *  - `classifyIndexationRow` / `summarizeIndexationCategories` : compteurs du
 *    tableau de bord.
 *  - `buildRevisionCalendar` / `revisionCalendarToCsv` : calendrier
 *    prévisionnel 12 mois, calculé avec le service unique
 *    `computeRevisionProposal` (aucun calcul de révision parallèle).
 */

import type { IndexationRegime } from "@/generated/prisma/client";
import {
  computeRevisionProposal,
  formatIndexQuarter,
  getApplicableIndexYear,
  getEffectiveRevisionFrequency,
  getLegalIndexCap,
  getScheduleDate,
  getScheduleSituation,
  parseIndexQuarter,
  resolveIndexationRegime,
  startOfDay,
  type CapTerritory,
  type RevisionBlockCode,
  type RevisionHistoryEntry,
  type RevisionLeaseInput,
  type RevisionProposal,
  type RevisionProposalContext,
  type RevisionScheduleInput,
} from "@/lib/rent-revision-proposal";
import { getEstimatedReleaseDate, isIndexReleasedAt } from "@/lib/insee-release";

const DAY_MS = 86_400_000;
const YEAR_MS = 365.25 * DAY_MS;
const round2 = (n: number) => Math.round(Number((n * 100).toFixed(6))) / 100;

type IndexRow = { quarter: number; year: number; value: number; releasedAt?: Date | null };

// ── Périodicité ─────────────────────────────────────────────────────────────

/** Nombre d'échéances de loyer par an (`Lease.paymentFrequency` ; le loyer HT est exprimé par échéance). */
export function periodsPerYear(paymentFrequency: string | null | undefined): number {
  switch (paymentFrequency) {
    case "TRIMESTRIEL":
      return 4;
    case "SEMESTRIEL":
      return 2;
    case "ANNUEL":
      return 1;
    default:
      return 12;
  }
}

export const PAYMENT_FREQUENCY_LABELS: Record<string, string> = {
  MENSUEL: "mensuel",
  TRIMESTRIEL: "trimestriel",
  SEMESTRIEL: "semestriel",
  ANNUEL: "annuel",
};

export const REGIME_LABELS: Record<IndexationRegime, string> = {
  LOI_1989: "Loi 1989 (habitation)",
  ECHELLE_MOBILE: "Échelle mobile",
  REVISION_TRIENNALE: "Révision triennale",
  CONTRACTUEL: "Contractuel",
};

// ── Année de l'indice applicable (même règle que computeRevisionProposal) ──

/**
 * Année du trimestre `quarter` applicable à `date` : délai forfaitaire de
 * parution, corrigé par la date de parution constatée (`releasedAt`) quand
 * elle est connue.
 */
export function resolveApplicableIndexYear(indexType: string, quarter: number, date: Date, indices: IndexRow[]): number {
  let year = getApplicableIndexYear(indexType, quarter, date);
  const row = (y: number) => indices.find((i) => i.quarter === quarter && i.year === y);
  const next = row(year + 1);
  const current = row(year);
  if (next?.releasedAt && isIndexReleasedAt({ indexType, quarter, year: year + 1, releasedAt: next.releasedAt }, date)) {
    year += 1;
  } else if (current?.releasedAt && !isIndexReleasedAt({ indexType, quarter, year, releasedAt: current.releasedAt }, date)) {
    year -= 1;
  }
  return year;
}

// ── I8 : analyse des écarts ───────────────────────────────────────────────

export interface IndexationGapInput {
  regime: IndexationRegime;
  indexType: string | null;
  baseRentHT: number;
  currentRentHT: number;
  initialIndexValue: number | null;
  initialIndexQuarter: string | null;
  fixedAnnualIndexationRate: number | null;
  paymentFrequency: string | null;
  schedule: RevisionScheduleInput;
  /** Avenants de loyer (nouveau loyer renseigné) : le calcul théorique repart du dernier */
  amendments?: Array<{ effectiveDate: Date; newRentHT: number | null; amendmentNumber?: number | null }>;
  indices: IndexRow[];
  territory?: CapTerritory;
  tenantIsSme?: boolean;
  /** Proposition du service unique : ce qui est récupérable aujourd'hui */
  proposal: Pick<RevisionProposal, "isDue" | "newRentHT" | "blockReason" | "pendingRevision">;
  now: Date;
}

export interface IndexationGap {
  computable: boolean;
  /** Motif si le loyer théorique n'est pas calculable */
  reason: string | null;
  theoreticalRentHT: number | null;
  /** Ex. « IRL T2 2026 (145,20) / T2 2021 (130,00) » */
  referenceLabel: string | null;
  /** Avenant de loyer servant de point de départ (sinon loyer de base du bail) */
  rebasedOn: string | null;
  periodsPerYear: number;
  /** Écart par échéance de loyer (théorique − perçu ; négatif = au-dessus du théorique) */
  gapPerPeriodHT: number | null;
  gapAnnualHT: number | null;
  gapPct: number | null;
  /** Part récupérable par une révision (annualisée) */
  recoverableAnnualHT: number;
  /** Part définitivement perdue (habitation : années non réclamées, gel DPE) */
  lostAnnualHT: number;
}

function emptyGap(reason: string, perYear: number): IndexationGap {
  return {
    computable: false,
    reason,
    theoreticalRentHT: null,
    referenceLabel: null,
    rebasedOn: null,
    periodsPerYear: perYear,
    gapPerPeriodHT: null,
    gapAnnualHT: null,
    gapPct: null,
    recoverableAnnualHT: 0,
    lostAnnualHT: 0,
  };
}

const fmtIndex = (v: number) => v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function computeIndexationGap(input: IndexationGapInput): IndexationGap {
  const perYear = periodsPerYear(input.paymentFrequency);
  if (!input.indexType) return emptyGap("Bail sans indexation", perYear);

  const today = input.now;
  // Point de départ : dernier avenant de loyer en vigueur, sinon loyer de base du bail.
  const amendment = [...(input.amendments ?? [])]
    .filter((a) => a.newRentHT != null && a.effectiveDate.getTime() <= today.getTime())
    .sort((a, b) => b.effectiveDate.getTime() - a.effectiveDate.getTime())[0];
  const startRent = amendment ? (amendment.newRentHT as number) : input.baseRentHT;
  const startDate = amendment?.effectiveDate ?? null;
  const rebasedOn = amendment
    ? `Avenant${amendment.amendmentNumber ? ` n° ${amendment.amendmentNumber}` : ""} du ${amendment.effectiveDate.toLocaleDateString("fr-FR")}`
    : null;
  if (!(startRent > 0)) return emptyGap("Loyer de base non renseigné", perYear);

  // Échéances passées depuis le point de départ.
  const dueDates: Date[] = [];
  for (let k = 0; k < 2000; k++) {
    const d = getScheduleDate(input.schedule, k);
    if (d.getTime() > today.getTime()) break;
    if (!startDate || d.getTime() > startDate.getTime()) dueDates.push(d);
  }
  const lastDue = dueDates[dueDates.length - 1] ?? null;

  let theoretical: number;
  let referenceLabel: string | null;

  if (input.indexType === "POURCENTAGE_FIXE") {
    const rate = input.fixedAnnualIndexationRate;
    if (rate == null) return emptyGap("Taux fixe non renseigné", perYear);
    const n = dueDates.length; // une application du taux par échéance
    theoretical = round2(startRent * Math.pow(1 + rate / 100, n));
    referenceLabel = `+${rate} % × ${n} échéance${n > 1 ? "s" : ""}`;
  } else {
    const initialQuarter = parseIndexQuarter(input.initialIndexQuarter);
    if (!initialQuarter) return emptyGap("Indice initial du bail non renseigné", perYear);
    const q = initialQuarter.quarter;
    const find = (y: number) => input.indices.find((i) => i.quarter === q && i.year === y) ?? null;

    let start: { value: number; year: number };
    if (amendment && startDate) {
      const y = resolveApplicableIndexYear(input.indexType, q, startDate, input.indices);
      const row = find(y);
      if (!row) return emptyGap(`Indice ${input.indexType} ${formatIndexQuarter(q, y)} introuvable (avenant)`, perYear);
      start = { value: row.value, year: y };
    } else {
      if (input.initialIndexValue == null || input.initialIndexValue <= 0) {
        return emptyGap("Indice initial du bail non renseigné", perYear);
      }
      start = { value: input.initialIndexValue, year: initialQuarter.year };
    }

    let refYear = lastDue ? resolveApplicableIndexYear(input.indexType, q, lastDue, input.indices) : start.year;
    // Indice pas encore importé : dernier indice connu du même trimestre.
    while (refYear > start.year && !find(refYear)) refYear--;
    if (refYear <= start.year) {
      theoretical = startRent;
      referenceLabel = `${input.indexType} ${formatIndexQuarter(q, start.year)} (aucune variation échue)`;
    } else {
      const ref = find(refYear) as IndexRow;
      const capOpts = { territory: input.territory ?? "METROPOLE", tenantIsSme: Boolean(input.tenantIsSme) };
      let factor = ref.value / start.value;
      const cappedYears: number[] = [];
      for (let y = start.year + 1; y <= refYear; y++) {
        if (getLegalIndexCap(input.indexType, q, y, capOpts)) cappedYears.push(y);
      }
      if (cappedYears.length > 0) {
        factor = 1;
        let prev = start.value;
        for (let y = start.year + 1; y <= refYear; y++) {
          const row = find(y);
          if (!row) return emptyGap(`Indice ${input.indexType} ${formatIndexQuarter(q, y)} manquant (plafond légal)`, perYear);
          let f = row.value / prev;
          const cap = getLegalIndexCap(input.indexType, q, y, capOpts);
          if (cap && f > 1 + cap.maxAnnualVariationPct / 100) f = 1 + cap.maxAnnualVariationPct / 100;
          factor *= f;
          prev = row.value;
        }
      }
      theoretical = round2(startRent * factor);
      referenceLabel = `${input.indexType} ${formatIndexQuarter(q, refYear)} (${fmtIndex(ref.value)}) / ${formatIndexQuarter(q, start.year)} (${fmtIndex(start.value)})${cappedYears.length > 0 ? " · plafond légal" : ""}`;
    }
  }

  const gap = round2(theoretical - input.currentRentHT);
  let recoverablePerPeriod = 0;
  let lostPerPeriod = 0;
  if (gap > 0) {
    if (input.regime === "LOI_1989") {
      const p = input.proposal;
      let attainable = input.currentRentHT;
      if (p.pendingRevision) attainable = p.pendingRevision.newRentHT;
      else if (p.isDue && p.blockReason === null && p.newRentHT != null) attainable = p.newRentHT;
      recoverablePerPeriod = Math.min(gap, Math.max(0, round2(attainable - input.currentRentHT)));
      lostPerPeriod = round2(gap - recoverablePerPeriod);
    } else {
      recoverablePerPeriod = gap;
    }
  }

  return {
    computable: true,
    reason: null,
    theoreticalRentHT: theoretical,
    referenceLabel,
    rebasedOn,
    periodsPerYear: perYear,
    gapPerPeriodHT: gap,
    gapAnnualHT: round2(gap * perYear),
    gapPct: input.currentRentHT > 0 ? Math.round((gap / input.currentRentHT) * 10000) / 100 : null,
    recoverableAnnualHT: round2(recoverablePerPeriod * perYear),
    lostAnnualHT: round2(lostPerPeriod * perYear),
  };
}

// ── Tableau de bord : catégories ──────────────────────────────────────────

export const INDEXATION_CATEGORIES = [
  "TO_PREPARE",
  "PENDING",
  "AWAITING_INSEE",
  "BLOCKED",
  "VALIDATED_UNNOTIFIED",
  "INTEGRITY",
  "CHECK_ERROR",
] as const;
export type IndexationCategory = (typeof INDEXATION_CATEGORIES)[number];

export const INDEXATION_CATEGORY_LABELS: Record<IndexationCategory, string> = {
  TO_PREPARE: "À préparer",
  PENDING: "En attente de validation",
  AWAITING_INSEE: "En attente parution INSEE",
  BLOCKED: "Bloquées",
  VALIDATED_UNNOTIFIED: "Validées non notifiées",
  INTEGRITY: "Anomalies de cohérence",
  CHECK_ERROR: "Erreurs du dernier contrôle",
};

/** Paramètre d'URL `?filtre=` ↔ catégorie (lien depuis le digest). */
export const INDEXATION_CATEGORY_SLUGS: Record<IndexationCategory, string> = {
  TO_PREPARE: "a-preparer",
  PENDING: "en-attente",
  AWAITING_INSEE: "attente-insee",
  BLOCKED: "bloquees",
  VALIDATED_UNNOTIFIED: "non-notifiees",
  INTEGRITY: "anomalies",
  CHECK_ERROR: "erreurs-controle",
};

export function categoryFromSlug(slug: string | null | undefined): IndexationCategory | null {
  if (!slug) return null;
  const found = (Object.entries(INDEXATION_CATEGORY_SLUGS) as Array<[IndexationCategory, string]>).find(([, s]) => s === slug);
  return found?.[0] ?? null;
}

/** Motifs de blocage nécessitant une action sur le bail (hors attente INSEE). */
export const BLOCKING_CODES: ReadonlySet<RevisionBlockCode> = new Set<RevisionBlockCode>([
  "FIXED_RATE_MISSING",
  "BASE_QUARTER_MISSING",
  "BASE_INDEX_MISSING",
  "DPE_FREEZE",
  "INDEX_HISTORY_MISSING",
  "VARIATION_TOO_HIGH",
]);

/** Délai au-delà duquel une révision validée non notifiée n'est plus signalée. */
export const UNNOTIFIED_LOOKBACK_DAYS = 365;

export interface ClassifyInput {
  proposal: Pick<RevisionProposal, "isDue" | "blockReason" | "pendingRevision">;
  /** Dernière révision validée (avec changement de loyer) */
  lastValidated: { effectiveDate: Date; previousRentHT: number; newRentHT: number; notifiedAt: Date | null } | null;
  integrityIssueCount: number;
  checkError: string | null;
  now: Date;
}

/** Révision générable : due, sans proposition en attente, sans blocage (NO_CHANGE = échéance à enregistrer). */
export function canGenerateRevision(proposal: Pick<RevisionProposal, "isDue" | "blockReason" | "pendingRevision">): boolean {
  if (proposal.pendingRevision || !proposal.isDue) return false;
  return proposal.blockReason === null || proposal.blockReason.code === "NO_CHANGE";
}

export function classifyIndexationRow(input: ClassifyInput): IndexationCategory[] {
  const cats: IndexationCategory[] = [];
  const { proposal } = input;
  const code = proposal.blockReason?.code ?? null;
  if (canGenerateRevision(proposal)) cats.push("TO_PREPARE");
  if (proposal.pendingRevision) cats.push("PENDING");
  if (code === "INDEX_NOT_PUBLISHED") cats.push("AWAITING_INSEE");
  if (code && BLOCKING_CODES.has(code)) cats.push("BLOCKED");
  const v = input.lastValidated;
  if (
    v &&
    !v.notifiedAt &&
    Math.abs(v.newRentHT - v.previousRentHT) > 0.005 &&
    input.now.getTime() - v.effectiveDate.getTime() <= UNNOTIFIED_LOOKBACK_DAYS * DAY_MS
  ) {
    cats.push("VALIDATED_UNNOTIFIED");
  }
  if (input.integrityIssueCount > 0) cats.push("INTEGRITY");
  if (input.checkError) cats.push("CHECK_ERROR");
  return cats;
}

export function summarizeIndexationCategories(rows: Array<{ categories: IndexationCategory[] }>): Record<IndexationCategory, number> {
  const counts = Object.fromEntries(INDEXATION_CATEGORIES.map((c) => [c, 0])) as Record<IndexationCategory, number>;
  for (const row of rows) for (const c of row.categories) counts[c]++;
  return counts;
}

// ── Calendrier prévisionnel ───────────────────────────────────────────────

export interface CalendarLeaseInput {
  leaseId: string;
  tenantName: string;
  lotLabel: string;
  paymentFrequency: string | null;
  lease: RevisionLeaseInput;
  revisions: RevisionHistoryEntry[];
  indices: IndexRow[];
  context?: Pick<RevisionProposalContext, "dpeClass" | "dpeSource" | "territory" | "lastFixationRentHT">;
}

export type CalendarEventStatus = "PENDING" | "INDEX_KNOWN" | "INDEX_EXPECTED" | "NO_CHANGE" | "BLOCKED";

export const CALENDAR_STATUS_LABELS: Record<CalendarEventStatus, string> = {
  PENDING: "En attente de validation",
  INDEX_KNOWN: "Indice connu",
  INDEX_EXPECTED: "Indice attendu",
  NO_CHANGE: "Aucune variation",
  BLOCKED: "Bloquée",
};

export interface CalendarEvent {
  leaseId: string;
  tenantName: string;
  lotLabel: string;
  scheduledDate: Date;
  effectiveDate: Date;
  /** Échéance antérieure au mois en cours, non encore traitée */
  overdue: boolean;
  indexType: string | null;
  /** « IRL T3 2026 » ou « Taux fixe 2 % » */
  indexLabel: string | null;
  releaseDate: Date | null;
  releaseSource: "observed" | "estimated" | null;
  currentRentHT: number;
  estimatedRentHT: number | null;
  annualImpactHT: number | null;
  /** Impact sur les revenus de la fenêtre (de la date d'effet à la fin des 12 mois) */
  windowImpactHT: number | null;
  status: CalendarEventStatus;
  note: string | null;
}

export interface CalendarMonth {
  key: string;
  label: string;
  events: CalendarEvent[];
  annualImpactHT: number;
  windowImpactHT: number;
}

export interface RevisionCalendar {
  start: Date;
  end: Date;
  months: CalendarMonth[];
  eventCount: number;
  /** Échéances dont le loyer estimé n'est pas encore connu (indice non paru) */
  unknownCount: number;
  annualImpactHT: number;
  windowImpactHT: number;
}

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

function parseFormulaReference(formula: string | null | undefined): { quarter: number; year: number } | null {
  const m = formula?.match(/\[T([1-4]) (\d{4})\]/);
  return m ? { quarter: Number(m[1]), year: Number(m[2]) } : null;
}

function expectedReference(
  lease: RevisionLeaseInput,
  scheduledDate: Date,
  indices: IndexRow[],
): { quarter: number; year: number } | null {
  if (!lease.indexType || lease.indexType === "POURCENTAGE_FIXE") return null;
  const base = parseIndexQuarter(lease.baseIndexQuarter);
  if (!base) return null;
  let year = resolveApplicableIndexYear(lease.indexType, base.quarter, scheduledDate, indices);
  if (year <= base.year) year = base.year + 1;
  return { quarter: base.quarter, year };
}

/**
 * Échéances de révision des `months` prochains mois (à partir du 1er du mois
 * courant), une par bail et par échéance, chaque loyer étant calculé par
 * `computeRevisionProposal` en enchaînant les échéances. Les échéances déjà
 * dues et non traitées sont rattachées au mois courant (`overdue`).
 */
export function buildRevisionCalendar(
  leases: CalendarLeaseInput[],
  opts: { now: Date; months?: number },
): RevisionCalendar {
  const monthsCount = opts.months ?? 12;
  const today = startOfDay(opts.now);
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const end = new Date(today.getFullYear(), today.getMonth() + monthsCount, 1);
  const events: CalendarEvent[] = [];

  const windowImpact = (annual: number | null, effective: Date): number | null => {
    if (annual === null) return null;
    const from = Math.max(effective.getTime(), today.getTime());
    const fraction = Math.max(0, end.getTime() - from) / YEAR_MS;
    return round2(annual * Math.min(1, fraction));
  };

  for (const input of leases) {
    const lease: RevisionLeaseInput = { ...input.lease };
    if (!lease.indexType || lease.status !== "EN_COURS") continue;
    const perYear = periodsPerYear(input.paymentFrequency);
    const regime = resolveIndexationRegime(lease);
    const schedule: RevisionScheduleInput = {
      startDate: lease.startDate,
      entryDate: lease.entryDate,
      revisionDateBasis: lease.revisionDateBasis,
      revisionCustomMonth: lease.revisionCustomMonth,
      revisionCustomDay: lease.revisionCustomDay,
      frequencyMonths: getEffectiveRevisionFrequency(regime, lease.revisionFrequency),
    };
    const working: RevisionHistoryEntry[] = input.revisions.map((r) => ({ ...r }));
    let uncertain = false;
    const isFixed = lease.indexType === "POURCENTAGE_FIXE";
    const fixedLabel = isFixed ? `Taux fixe ${lease.fixedAnnualIndexationRate ?? "?"} %` : null;
    const releaseOf = (ref: { quarter: number; year: number }) => {
      const row = input.indices.find((i) => i.quarter === ref.quarter && i.year === ref.year);
      if (row?.releasedAt) return { date: row.releasedAt, source: "observed" as const };
      return { date: getEstimatedReleaseDate(lease.indexType as string, ref.year, ref.quarter), source: "estimated" as const };
    };
    const base = {
      leaseId: input.leaseId,
      tenantName: input.tenantName,
      lotLabel: input.lotLabel,
      indexType: lease.indexType,
    };

    // Proposition en attente : affichée telle quelle, puis considérée comme validée.
    const pendingIdx = working.findIndex((r) => r.status === "PROPOSEE");
    if (pendingIdx >= 0) {
      const pending = working[pendingIdx];
      const scheduled = pending.scheduledDate ?? pending.effectiveDate;
      const ref = parseFormulaReference(pending.formula);
      const release = ref && !isFixed ? releaseOf(ref) : null;
      const annual = round2((pending.newRentHT - pending.previousRentHT) * perYear);
      if (pending.effectiveDate.getTime() < end.getTime()) {
        events.push({
          ...base,
          scheduledDate: scheduled,
          effectiveDate: pending.effectiveDate,
          overdue: scheduled.getTime() < start.getTime(),
          indexLabel: isFixed ? fixedLabel : ref ? `${lease.indexType} ${formatIndexQuarter(ref.quarter, ref.year)}` : lease.indexType,
          releaseDate: release?.date ?? null,
          releaseSource: release?.source ?? null,
          currentRentHT: pending.previousRentHT,
          estimatedRentHT: pending.newRentHT,
          annualImpactHT: annual,
          windowImpactHT: windowImpact(annual, pending.effectiveDate),
          status: "PENDING",
          note: Math.abs(pending.previousRentHT - lease.currentRentHT) > 0.005 ? "Proposition obsolète : loyer modifié depuis" : null,
        });
      }
      working[pendingIdx] = { ...pending, status: "VALIDEE" };
      lease.currentRentHT = pending.newRentHT;
      if (ref && !isFixed) {
        const row = input.indices.find((i) => i.quarter === ref.quarter && i.year === ref.year);
        if (row) {
          lease.baseIndexValue = row.value;
          lease.baseIndexQuarter = formatIndexQuarter(ref.quarter, ref.year);
        } else {
          uncertain = true;
        }
      } else if (!isFixed) {
        uncertain = true;
      }
    }

    let previousNext = -1;
    for (let guard = 0; guard < 60; guard++) {
      const situation = getScheduleSituation(schedule, working, new Date(0));
      const next = situation.nextScheduledDate;
      if (next.getTime() >= end.getTime() || next.getTime() === previousNext) break;
      previousNext = next.getTime();
      const overdue = next.getTime() < today.getTime();
      const p = computeRevisionProposal(lease, {
        ...input.context,
        now: overdue ? today : next,
        // Échéance future : horizon d'un jour pour couvrir une échéance datée à une heure non nulle.
        horizonDays: overdue ? 0 : 1,
        indices: input.indices,
        revisions: working,
      });
      const scheduled = p.scheduledDate ?? next;
      const effective = p.effectiveDate ?? scheduled;
      const code = p.blockReason?.code ?? null;
      const previousRent = lease.currentRentHT;

      let status: CalendarEventStatus;
      let estimated: number | null = null;
      let indexLabel: string | null = fixedLabel;
      let release: { date: Date; source: "observed" | "estimated" } | null = null;
      let note: string | null = null;

      if (p.reference) {
        indexLabel = `${lease.indexType} ${formatIndexQuarter(p.reference.quarter, p.reference.year)}`;
        release = releaseOf(p.reference);
      } else if (!isFixed) {
        const ref = expectedReference(lease, scheduled, input.indices);
        if (ref) {
          indexLabel = `${lease.indexType} ${formatIndexQuarter(ref.quarter, ref.year)}`;
          release = releaseOf(ref);
        }
      }

      if (code === null) {
        status = "INDEX_KNOWN";
        estimated = p.newRentHT;
      } else if (code === "NO_CHANGE") {
        status = "NO_CHANGE";
        estimated = previousRent;
      } else if (code === "INDEX_NOT_PUBLISHED") {
        status = "INDEX_EXPECTED";
        note = "Loyer estimé dès la parution de l'indice";
      } else {
        status = "BLOCKED";
        note = p.blockReason?.message ?? null;
        if (code === "DPE_FREEZE") estimated = previousRent;
      }
      if (uncertain && status !== "BLOCKED") {
        estimated = null;
        note = "Dépend d'une échéance précédente non encore chiffrée";
        if (status === "INDEX_KNOWN" || status === "NO_CHANGE") status = "INDEX_EXPECTED";
      }
      if (status === "INDEX_KNOWN" && p.alerts.length > 0) {
        note = p.alerts.find((a) => a.code === "LEGAL_CAP_APPLIED" || a.code === "HABITATION_YEARS_LOST")?.message ?? note;
      }

      const annual = estimated === null ? null : round2((estimated - previousRent) * perYear);
      events.push({
        ...base,
        scheduledDate: scheduled,
        effectiveDate: effective,
        overdue: scheduled.getTime() < start.getTime(),
        indexLabel,
        releaseDate: release?.date ?? null,
        releaseSource: release?.source ?? null,
        currentRentHT: previousRent,
        estimatedRentHT: estimated,
        annualImpactHT: annual,
        windowImpactHT: windowImpact(annual, effective),
        status,
        note,
      });

      // Échéance considérée comme traitée pour enchaîner la suivante.
      working.push({
        id: `projection-${guard}`,
        status: "VALIDEE",
        scheduledDate: scheduled,
        effectiveDate: effective,
        previousRentHT: previousRent,
        newRentHT: estimated ?? previousRent,
        formula: p.formula,
      });
      if (estimated === null) {
        uncertain = true;
      } else {
        lease.currentRentHT = estimated;
        if (p.reference && !isFixed) {
          lease.baseIndexValue = p.reference.value;
          lease.baseIndexQuarter = formatIndexQuarter(p.reference.quarter, p.reference.year);
        }
      }
    }
  }

  events.sort((a, b) => a.scheduledDate.getTime() - b.scheduledDate.getTime() || a.tenantName.localeCompare(b.tenantName, "fr"));

  const months: CalendarMonth[] = [];
  for (let i = 0; i < monthsCount; i++) {
    const d = new Date(start.getFullYear(), start.getMonth() + i, 1);
    months.push({
      key: monthKey(d),
      label: d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" }),
      events: [],
      annualImpactHT: 0,
      windowImpactHT: 0,
    });
  }
  for (const e of events) {
    const key = e.overdue ? months[0].key : monthKey(e.scheduledDate);
    const month = months.find((m) => m.key === key);
    if (!month) continue;
    month.events.push(e);
    month.annualImpactHT = round2(month.annualImpactHT + (e.annualImpactHT ?? 0));
    month.windowImpactHT = round2(month.windowImpactHT + (e.windowImpactHT ?? 0));
  }

  const kept = months.flatMap((m) => m.events);
  return {
    start,
    end,
    months,
    eventCount: kept.length,
    unknownCount: kept.filter((e) => e.estimatedRentHT === null && e.status !== "BLOCKED").length,
    annualImpactHT: round2(kept.reduce((s, e) => s + (e.annualImpactHT ?? 0), 0)),
    windowImpactHT: round2(kept.reduce((s, e) => s + (e.windowImpactHT ?? 0), 0)),
  };
}

// ── Export CSV ───────────────────────────────────────────────────────────

function csvCell(value: string | number | null | undefined): string {
  const s = value == null ? "" : String(value);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const csvAmount = (n: number | null) => (n === null ? "" : n.toFixed(2).replace(".", ","));
const csvDate = (d: Date | null) => (d ? d.toLocaleDateString("fr-FR") : "");

export const REVISION_CALENDAR_CSV_HEADER = [
  "Mois",
  "Échéance",
  "Date d'effet",
  "Locataire",
  "Lot",
  "Indice",
  "Parution",
  "Source parution",
  "Loyer actuel HT",
  "Loyer estimé HT",
  "Impact annuel HT",
  "Impact sur la période HT",
  "Statut",
  "Remarque",
];

/** CSV « ; » (Excel FR), montants à virgule, précédé d'un BOM UTF-8. */
export function revisionCalendarToCsv(calendar: RevisionCalendar): string {
  const lines = [REVISION_CALENDAR_CSV_HEADER.map(csvCell).join(";")];
  for (const month of calendar.months) {
    for (const e of month.events) {
      lines.push(
        [
          month.label,
          csvDate(e.scheduledDate) + (e.overdue ? " (en retard)" : ""),
          csvDate(e.effectiveDate),
          e.tenantName,
          e.lotLabel,
          e.indexLabel ?? "",
          csvDate(e.releaseDate),
          e.releaseSource === "observed" ? "constatée" : e.releaseSource === "estimated" ? "estimée" : "",
          csvAmount(e.currentRentHT),
          csvAmount(e.estimatedRentHT),
          csvAmount(e.annualImpactHT),
          csvAmount(e.windowImpactHT),
          CALENDAR_STATUS_LABELS[e.status],
          e.note ?? "",
        ]
          .map(csvCell)
          .join(";"),
      );
    }
  }
  lines.push(
    ["Total", "", "", "", "", "", "", "", "", "", csvAmount(calendar.annualImpactHT), csvAmount(calendar.windowImpactHT), "", ""]
      .map(csvCell)
      .join(";"),
  );
  return `﻿${lines.join("\r\n")}\r\n`;
}
