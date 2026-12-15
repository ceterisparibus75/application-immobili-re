/**
 * Rappels d'indexation non facturés — À TITRE D'INFORMATION UNIQUEMENT.
 *
 * Décision du gérant : aucun appel rétroactif, aucune facture complémentaire
 * n'est générée automatiquement. Ce module PUR (aucun accès base) chiffre,
 * pour chaque appel de loyer émis, l'écart entre le loyer HT facturé et le
 * loyer théorique indexé de la période ; la décision de réclamer relève du
 * gestionnaire.
 *
 * Périmètre :
 *  - régimes ECHELLE_MOBILE et CONTRACTUEL uniquement (la loi 1989 interdit le
 *    rattrapage ; la révision triennale ne prend effet qu'à la demande) ;
 *  - prescription : appels dont la période débute dans les 5 dernières années
 *    (art. 2224 C. civ. / L. 145-60 C. com. pour l'action en paiement) ;
 *  - APPEL_LOYER non annulés ; loyer facturé = lignes « Loyer … » de l'appel,
 *    diminuées des lignes « Loyer … » des avoirs qui s'y rattachent.
 *
 * Loyer théorique : chaîne des révisions recalculée échéance par échéance par
 * le service unique `computeRevisionProposal` (même règle que les révisions :
 * indice applicable, plafonds légaux, clauses particulières) depuis le loyer et
 * l'indice initiaux du bail, comme si chaque échéance avait été appliquée à
 * temps ; un avenant de loyer relance la chaîne (nouvel indice de base : celui
 * applicable à sa date d'effet). Montant d'une période = somme, jour par jour
 * (Europe/Paris), du loyer théorique en vigueur / nombre de jours de l'échéance
 * nominale : les périodes partielles et les révisions en cours de période sont
 * donc proratisées. Les périodes couvertes par un palier, un loyer progressif
 * ou une franchise sont exclues (loyer contractuel hors indexation).
 */

import type { IndexationRegime, RevisionStatus } from "@/generated/prisma/client";
import {
  addMonthsClamped,
  computeRevisionProposal,
  formatIndexQuarter,
  getEffectiveRevisionFrequency,
  getScheduleDate,
  parseIndexQuarter,
  resolveIndexationRegime,
  type CapTerritory,
  type RevisionHistoryEntry,
  type RevisionLeaseInput,
} from "@/lib/rent-revision-proposal";
import { periodsPerYear, resolveApplicableIndexYear } from "@/lib/indexation-tracking";
import { isInvoiceEmitted } from "@/lib/invoice-outstanding";
import { addParisDays, formatDateFr, parisDaysBetween, toParisDay } from "@/lib/paris-date";

/** Régimes ouvrant droit à un rappel (effet à l'échéance, sans demande préalable). */
export const ARREARS_REGIMES: ReadonlySet<IndexationRegime> = new Set<IndexationRegime>(["ECHELLE_MOBILE", "CONTRACTUEL"]);

/** Prescription de l'action en paiement des loyers (années). */
export const ARREARS_PRESCRIPTION_YEARS = 5;

/** Écart en deçà duquel la période est considérée conforme (arrondis). */
const TOLERANCE_HT = 0.01;

const round2 = (n: number) => Math.round(Number((n * 100).toFixed(6))) / 100;

/** Ligne de loyer d'une facture (le libellé commence par « Loyer »). */
export const RENT_LINE_PATTERN = /^\s*loyer\b/i;

export interface ArrearsLeaseInput extends RevisionLeaseInput {
  baseRentHT: number;
  initialIndexValue?: number | null;
  initialIndexQuarter?: string | null;
  paymentFrequency?: string | null;
  exitDate?: Date | null;
  rentFreeMonths?: number | null;
  progressiveRent?: unknown;
  rentSteps?: Array<{ startDate: Date; endDate: Date | null; rentHT: number }>;
  amendments?: Array<{ effectiveDate: Date; newRentHT: number | null; amendmentNumber?: number | null }>;
  /** Territoire du logement (plafonds IRL) */
  territory?: CapTerritory;
}

export interface ArrearsInvoiceLine {
  label: string;
  totalHT: number;
}

export interface ArrearsInvoiceInput {
  id: string;
  invoiceNumber: string | null;
  invoiceType: string;
  status: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  lines: ArrearsInvoiceLine[];
  /** Avoirs rattachés à l'appel (non annulés) */
  creditNotes?: Array<{ status?: string; lines: ArrearsInvoiceLine[] }>;
}

export interface ArrearsRevisionInput {
  status: RevisionStatus | string;
  effectiveDate: Date;
  previousRentHT: number;
  newRentHT: number;
}

export interface ArrearsIndexRow {
  quarter: number;
  year: number;
  value: number;
  releasedAt?: Date | null;
}

export type ArrearsPeriodStatus = "OK" | "UNDER_BILLED" | "OVER_BILLED" | "EXCLUDED" | "UNKNOWN";

export interface IndexationArrearsPeriod {
  invoiceId: string;
  invoiceNumber: string | null;
  periodStart: Date;
  periodEnd: Date;
  billedRentHT: number | null;
  /** Loyer que la facturation aurait dû appliquer d'après les révisions validées du bail */
  contractualRentHT: number | null;
  theoreticalRentHT: number | null;
  /** Théorique − facturé (positif : sous-facturé) */
  differenceHT: number | null;
  status: ArrearsPeriodStatus;
  note: string | null;
}

export interface TheoreticalRentStep {
  date: Date;
  rentHT: number;
  label: string;
}

export interface IndexationArrears {
  applicable: boolean;
  /** Motif si non applicable ou non calculable */
  reason: string | null;
  regime: IndexationRegime;
  /** Premier jour couvert (aujourd'hui − 5 ans) */
  prescriptionStart: Date;
  /** Loyer théorique connu jusqu'à cette date exclue (échéance bloquée), sinon null */
  computableUntil: Date | null;
  /** Chaîne du loyer théorique (départ, révisions, avenants) */
  theoreticalSteps: TheoreticalRentStep[];
  periods: IndexationArrearsPeriod[];
  /** Somme des écarts positifs (loyer sous-facturé) */
  totalUnderBilledHT: number;
  /** Somme des écarts négatifs, en valeur absolue (loyer sur-facturé) */
  totalOverBilledHT: number;
  underBilledCount: number;
  warnings: string[];
}

function emptyResult(regime: IndexationRegime, prescriptionStart: Date, reason: string): IndexationArrears {
  return {
    applicable: false,
    reason,
    regime,
    prescriptionStart,
    computableUntil: null,
    theoreticalSteps: [],
    periods: [],
    totalUnderBilledHT: 0,
    totalOverBilledHT: 0,
    underBilledCount: 0,
    warnings: [],
  };
}

const rentLinesTotal = (lines: ArrearsInvoiceLine[]) =>
  lines.filter((l) => RENT_LINE_PATTERN.test(l.label)).reduce((s, l) => s + l.totalHT, 0);

/** Loyer en vigueur un jour donné d'après une chaîne d'étapes triées. */
function rentAt(steps: TheoreticalRentStep[], day: Date): number {
  let rent = steps[0].rentHT;
  for (const s of steps) {
    if (s.date.getTime() <= day.getTime()) rent = s.rentHT;
    else break;
  }
  return rent;
}

/**
 * Chaîne du loyer théorique, échéance par échéance, jusqu'à `today`.
 * Retourne aussi la date à partir de laquelle le calcul n'est plus possible.
 */
function buildTheoreticalChain(
  lease: ArrearsLeaseInput,
  regime: IndexationRegime,
  indices: ArrearsIndexRow[],
  today: Date,
): { steps: TheoreticalRentStep[]; computableUntil: Date | null; warnings: string[]; error: string | null } {
  const warnings: string[] = [];
  const isFixed = lease.indexType === "POURCENTAGE_FIXE";
  const leaseStart = toParisDay(lease.startDate);
  const initialQuarterLabel = lease.initialIndexQuarter ?? lease.baseIndexQuarter;
  const initialValue = lease.initialIndexValue ?? lease.baseIndexValue;
  if (!isFixed && (!parseIndexQuarter(initialQuarterLabel) || initialValue == null || initialValue <= 0)) {
    return { steps: [], computableUntil: null, warnings, error: "Indice initial du bail non renseigné" };
  }
  if (!(lease.baseRentHT > 0)) {
    return { steps: [], computableUntil: null, warnings, error: "Loyer de base non renseigné" };
  }

  const schedule = {
    startDate: lease.startDate,
    entryDate: lease.entryDate,
    revisionDateBasis: lease.revisionDateBasis,
    revisionCustomMonth: lease.revisionCustomMonth,
    revisionCustomDay: lease.revisionCustomDay,
    frequencyMonths: getEffectiveRevisionFrequency(regime, lease.revisionFrequency),
  };
  const amendments = [...(lease.amendments ?? [])]
    .filter((a) => a.newRentHT != null && toParisDay(a.effectiveDate).getTime() <= today.getTime())
    .sort((a, b) => a.effectiveDate.getTime() - b.effectiveDate.getTime());

  const state: RevisionLeaseInput = {
    ...lease,
    status: "EN_COURS",
    indexationRegime: regime,
    currentRentHT: lease.baseRentHT,
    baseIndexValue: isFixed ? lease.baseIndexValue : initialValue,
    baseIndexQuarter: isFixed ? lease.baseIndexQuarter : initialQuarterLabel,
  };
  const steps: TheoreticalRentStep[] = [{ date: leaseStart, rentHT: lease.baseRentHT, label: "Loyer initial du bail" }];
  const working: RevisionHistoryEntry[] = [];
  let amendmentIdx = 0;

  /** Applique un avenant de loyer : nouveau loyer et nouvel indice de base. */
  const applyAmendment = (a: (typeof amendments)[number]): string | null => {
    const day = toParisDay(a.effectiveDate);
    state.currentRentHT = a.newRentHT as number;
    if (!isFixed && state.indexType) {
      const quarter = parseIndexQuarter(state.baseIndexQuarter)?.quarter as number;
      const year = resolveApplicableIndexYear(state.indexType, quarter, day, indices);
      const row = indices.find((i) => i.quarter === quarter && i.year === year);
      if (!row) return `Indice ${state.indexType} ${formatIndexQuarter(quarter, year)} introuvable (avenant du ${formatDateFr(day)})`;
      state.baseIndexValue = row.value;
      state.baseIndexQuarter = formatIndexQuarter(quarter, year);
    }
    steps.push({
      date: day,
      rentHT: state.currentRentHT,
      label: `Avenant${a.amendmentNumber ? ` n° ${a.amendmentNumber}` : ""} du ${formatDateFr(day)}`,
    });
    return null;
  };

  for (let k = 0; k < 2000; k++) {
    const due = getScheduleDate(schedule, k);
    if (due.getTime() > today.getTime()) break;
    while (amendmentIdx < amendments.length && toParisDay(amendments[amendmentIdx].effectiveDate).getTime() <= due.getTime()) {
      const error = applyAmendment(amendments[amendmentIdx++]);
      if (error) {
        warnings.push(error);
        return { steps, computableUntil: toParisDay(amendments[amendmentIdx - 1].effectiveDate), warnings, error: null };
      }
    }
    const p = computeRevisionProposal(state, {
      now: due,
      horizonDays: 0,
      indices,
      revisions: working,
      territory: lease.territory,
      lastFixationRentHT: lease.baseRentHT,
    });
    const code = p.blockReason?.code ?? null;
    if (code !== null && code !== "NO_CHANGE") {
      warnings.push(`Échéance du ${formatDateFr(due)} : ${p.blockReason?.message ?? code}`);
      return { steps, computableUntil: due, warnings, error: null };
    }
    const previous = state.currentRentHT;
    const next = p.newRentHT ?? previous;
    const effective = toParisDay(p.effectiveDate ?? due);
    if (Math.abs(next - previous) > 0.005) {
      steps.push({ date: effective, rentHT: next, label: p.formula ?? `Révision du ${formatDateFr(effective)}` });
    }
    working.push({
      id: `theoretical-${k}`,
      status: "VALIDEE",
      scheduledDate: p.scheduledDate ?? due,
      effectiveDate: effective,
      previousRentHT: previous,
      newRentHT: next,
      formula: p.formula,
    });
    state.currentRentHT = next;
    if (p.reference && !isFixed) {
      state.baseIndexValue = p.reference.value;
      state.baseIndexQuarter = formatIndexQuarter(p.reference.quarter, p.reference.year);
    }
  }
  while (amendmentIdx < amendments.length) {
    const error = applyAmendment(amendments[amendmentIdx++]);
    if (error) {
      warnings.push(error);
      return { steps, computableUntil: toParisDay(amendments[amendmentIdx - 1].effectiveDate), warnings, error: null };
    }
  }
  steps.sort((a, b) => a.date.getTime() - b.date.getTime());
  return { steps, computableUntil: null, warnings, error: null };
}

/** Motif d'exclusion d'une période (loyer contractuel hors indexation), ou null. */
function exclusionReason(lease: ArrearsLeaseInput, start: Date, end: Date): string | null {
  for (const step of lease.rentSteps ?? []) {
    const s = toParisDay(step.startDate);
    const e = step.endDate ? toParisDay(step.endDate) : null;
    if (s.getTime() <= end.getTime() && (!e || e.getTime() >= start.getTime())) return "Palier de loyer contractuel";
  }
  const effectiveStart = toParisDay(lease.entryDate ?? lease.startDate);
  const monthsSinceStart =
    (start.getFullYear() - effectiveStart.getFullYear()) * 12 + (start.getMonth() - effectiveStart.getMonth());
  if ((lease.rentFreeMonths ?? 0) > 0 && monthsSinceStart < Math.ceil(lease.rentFreeMonths ?? 0)) {
    return "Franchise de loyer";
  }
  const progressive = lease.progressiveRent;
  if (Array.isArray(progressive) && progressive.length > 0) {
    const total = (progressive as Array<{ months?: number }>).reduce((s, p) => s + (p.months ?? 0), 0);
    if (monthsSinceStart < total) return "Loyer progressif contractuel";
  }
  return null;
}

/**
 * Rappels d'indexation non facturés (information). Pure et déterministe.
 *
 * @param lease     bail (champs du service de révision + loyer/indice initiaux, paliers, avenants)
 * @param invoices  appels de loyer du bail (les autres types, les brouillons et les annulés sont ignorés, avoirs compris)
 * @param revisions révisions du bail (seules les VALIDEE servent au loyer contractuel affiché)
 * @param indices   indices INSEE du type du bail
 * @param now       date de calcul
 */
export function computeIndexationArrears(
  lease: ArrearsLeaseInput,
  invoices: ArrearsInvoiceInput[],
  revisions: ArrearsRevisionInput[],
  indices: ArrearsIndexRow[],
  now: Date,
): IndexationArrears {
  const today = toParisDay(now);
  const prescriptionStart = addMonthsClamped(today, -12 * ARREARS_PRESCRIPTION_YEARS);
  const regime = resolveIndexationRegime(lease);

  if (!lease.indexType) return emptyResult(regime, prescriptionStart, "Bail sans clause d'indexation");
  if (!ARREARS_REGIMES.has(regime)) {
    return emptyResult(
      regime,
      prescriptionStart,
      regime === "LOI_1989"
        ? "Habitation (loi 1989) : pas de rattrapage des révisions non réclamées"
        : "Révision triennale : effet à la date de la demande, sans rattrapage",
    );
  }

  const chain = buildTheoreticalChain(lease, regime, indices, today);
  if (chain.error) return emptyResult(regime, prescriptionStart, chain.error);

  // Loyer du bail d'après ses révisions validées (même lecture que la facturation, cf. rent-period).
  const validated = revisions
    .filter((r) => r.status === "VALIDEE")
    .sort((a, b) => a.effectiveDate.getTime() - b.effectiveDate.getTime());
  const contractualSteps: TheoreticalRentStep[] = [
    {
      date: new Date(0),
      rentHT: validated[0]?.previousRentHT ?? lease.currentRentHT,
      label: "Loyer du bail",
    },
    ...validated.map((r) => ({ date: toParisDay(r.effectiveDate), rentHT: r.newRentHT, label: "Révision validée" })),
  ];

  const months = 12 / periodsPerYear(lease.paymentFrequency);
  const activeFrom = toParisDay(lease.entryDate ?? lease.startDate);
  const activeTo = lease.exitDate ? toParisDay(lease.exitDate) : null;
  const periods: IndexationArrearsPeriod[] = [];

  const relevant = invoices
    // Seuls les appels émis comptent (règle unique invoice-outstanding.ts) : un brouillon n'est pas facturé.
    .filter((i) => i.invoiceType === "APPEL_LOYER" && isInvoiceEmitted(i.status) && i.periodStart && i.periodEnd)
    .sort((a, b) => (a.periodStart as Date).getTime() - (b.periodStart as Date).getTime());

  for (const invoice of relevant) {
    const start = toParisDay(invoice.periodStart as Date);
    const end = toParisDay(invoice.periodEnd as Date);
    if (start.getTime() < prescriptionStart.getTime() || start.getTime() > today.getTime()) continue;

    const credited = (invoice.creditNotes ?? [])
      .filter((c) => isInvoiceEmitted(c.status))
      .reduce((s, c) => s + Math.abs(rentLinesTotal(c.lines)), 0);
    const hasRentLine = invoice.lines.some((l) => RENT_LINE_PATTERN.test(l.label));
    const billed = hasRentLine ? round2(rentLinesTotal(invoice.lines) - credited) : null;
    const base: IndexationArrearsPeriod = {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      periodStart: start,
      periodEnd: end,
      billedRentHT: billed,
      contractualRentHT: null,
      theoreticalRentHT: null,
      differenceHT: null,
      status: "UNKNOWN",
      note: null,
    };

    if (billed === null) {
      periods.push({ ...base, note: "Aucune ligne de loyer identifiée sur l'appel" });
      continue;
    }
    const excluded = exclusionReason(lease, start, end);
    if (excluded) {
      periods.push({ ...base, status: "EXCLUDED", note: excluded });
      continue;
    }
    if (chain.computableUntil && end.getTime() >= chain.computableUntil.getTime()) {
      periods.push({
        ...base,
        note: `Loyer théorique non calculable à partir du ${formatDateFr(chain.computableUntil)}`,
      });
      continue;
    }

    // Échéance nominale : débute au 1er jour si la période commence un 1er, sinon finit avec elle.
    const nominalStart =
      start.getDate() === 1 ? start : addMonthsClamped(addParisDays(end, 1), -months);
    const nominalEnd = start.getDate() === 1 ? addParisDays(addMonthsClamped(start, months), -1) : end;
    const nominalDays = Math.max(1, parisDaysBetween(nominalStart, nominalEnd) + 1);

    let theoretical = 0;
    let contractual = 0;
    const from = start.getTime() < activeFrom.getTime() ? activeFrom : start;
    const to = activeTo && activeTo.getTime() < end.getTime() ? activeTo : end;
    // Jours Paris normalisés : le jour suivant se calcule en calendrier local.
    for (let day = from; day.getTime() <= to.getTime(); day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) {
      theoretical += rentAt(chain.steps, day) / nominalDays;
      contractual += rentAt(contractualSteps, day) / nominalDays;
    }
    theoretical = round2(theoretical);
    contractual = round2(contractual);
    const diff = round2(theoretical - billed);
    const status: ArrearsPeriodStatus =
      Math.abs(diff) < TOLERANCE_HT ? "OK" : diff > 0 ? "UNDER_BILLED" : "OVER_BILLED";
    let note: string | null = null;
    if (status === "UNDER_BILLED") {
      note =
        Math.abs(contractual - billed) < TOLERANCE_HT
          ? "Indexation non appliquée au bail"
          : "Facturé en deçà du loyer du bail";
    }
    periods.push({
      ...base,
      contractualRentHT: contractual,
      theoreticalRentHT: theoretical,
      differenceHT: diff,
      status,
      note,
    });
  }

  const under = periods.filter((p) => p.status === "UNDER_BILLED");
  const over = periods.filter((p) => p.status === "OVER_BILLED");
  return {
    applicable: true,
    reason: null,
    regime,
    prescriptionStart,
    computableUntil: chain.computableUntil,
    theoreticalSteps: chain.steps,
    periods,
    totalUnderBilledHT: round2(under.reduce((s, p) => s + (p.differenceHT ?? 0), 0)),
    totalOverBilledHT: round2(over.reduce((s, p) => s - (p.differenceHT ?? 0), 0)),
    underBilledCount: under.length,
    warnings: chain.warnings,
  };
}

// ── Sérialisation (props de composants client) ─────────────────────────────

export interface SerializedArrearsPeriod extends Omit<IndexationArrearsPeriod, "periodStart" | "periodEnd"> {
  periodStart: string;
  periodEnd: string;
}

export interface SerializedIndexationArrears
  extends Omit<IndexationArrears, "prescriptionStart" | "computableUntil" | "theoreticalSteps" | "periods"> {
  prescriptionStart: string;
  computableUntil: string | null;
  theoreticalSteps: Array<{ date: string; rentHT: number; label: string }>;
  periods: SerializedArrearsPeriod[];
}

export function serializeIndexationArrears(a: IndexationArrears): SerializedIndexationArrears {
  return {
    ...a,
    prescriptionStart: a.prescriptionStart.toISOString(),
    computableUntil: a.computableUntil?.toISOString() ?? null,
    theoreticalSteps: a.theoreticalSteps.map((s) => ({ ...s, date: s.date.toISOString() })),
    periods: a.periods.map((p) => ({ ...p, periodStart: p.periodStart.toISOString(), periodEnd: p.periodEnd.toISOString() })),
  };
}
