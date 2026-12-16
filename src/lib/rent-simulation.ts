/**
 * Simulateur d'indexation (fiche bail) — module PUR.
 *
 * Projette le loyer sur N années (1–9) à partir d'une hypothèse de variation
 * annuelle de l'indice (par défaut : moyenne des 3 dernières variations
 * annuelles de l'indice du bail). Réutilise les règles du service unique :
 * fréquence effective par régime, plafonds légaux (getLegalIndexCap), seuil
 * L. 145-39 (+25 % depuis la dernière fixation). Le lissage 10 %/an
 * (L. 145-34 et L. 145-38, déplafonnement) est calculé à titre informatif.
 *
 * Audit Codex du 16/12/2026 (A193 à A195) :
 *  - échéances = dates CONTRACTUELLES du calendrier commun (`getScheduleDate`,
 *    calculées depuis l'ancre du bail : le 29 février est conservé), jamais
 *    l'entrée dans la fenêtre de préparation de 30 jours ni une date déduite
 *    de la précédente ;
 *  - taux fixe : `fixedRateFactor`, la même fonction que le moteur de révision.
 *
 * Audit du 16/12/2026 (A443) : seuil L. 145-39 = `exceedsL145_39Threshold`, la
 * règle du moteur (centimes, seuil jamais arrondi avant la comparaison).
 */

import type { IndexationRegime } from "@/generated/prisma/client";
import {
  L145_39_THRESHOLD,
  addMonthsClamped,
  exceedsL145_39Threshold,
  applyContractualIndexationClauses,
  fixedRateFactor,
  getApplicableIndexYear,
  getCoveredScheduleIndex,
  getLegalIndexCap,
  getScheduleDate,
  startOfDay,
  type CapTerritory,
  type FixedRateMode,
  type RevisionProposal,
  type RevisionScheduleInput,
} from "@/lib/rent-revision-proposal";

export const SIMULATION_MIN_YEARS = 1;
export const SIMULATION_MAX_YEARS = 9;
/** Lissage du déplafonnement : hausse limitée à 10 % du loyer de l'année précédente. */
export const SMOOTHING_ANNUAL_CAP = 0.1;

const round2 = (n: number) => Math.round(Number((n * 100).toFixed(6))) / 100;

export interface RentSimulationInput {
  regime: IndexationRegime;
  indexType: string;
  /** Loyer de départ (loyer en vigueur ou proposé en attente) */
  startRentHT: number;
  /** Loyer de la dernière fixation (L. 145-39) */
  lastFixationRentHT: number | null;
  /** Calendrier contractuel du bail (même calcul que le moteur de révision) */
  schedule: RevisionScheduleInput;
  /** Rang de la première échéance projetée dans le calendrier */
  firstScheduleIndex: number;
  /**
   * Échéances absorbées par la première hausse (échéances non traitées dues,
   * comme le moteur de révision) ; 1 par défaut.
   */
  firstStepRevisionCount?: number;
  /** La première échéance est due et non préparée (projetée même si elle est passée) */
  firstStepDue?: boolean;
  /** Fréquence effective en mois (cf. getEffectiveRevisionFrequency) */
  frequencyMonths: number;
  /** Trimestre de référence du bail (plafonds légaux) */
  baseQuarter: number | null;
  tenantIsSme: boolean;
  territory: CapTerritory;
  /** Hypothèse de variation annuelle de l'indice, en % (ou taux fixe) */
  annualVariationPct: number;
  /** Taux fixe : règle d'application (A194), absente = `PAR_REVISION` */
  fixedRateMode?: FixedRateMode | string | null;
  years: number;
  now: Date;
  /** Loyer gelé (DPE F/G) : aucune hausse projetée */
  frozen?: boolean;
  /**
   * Gel DPE à partir de cette date (`dpeFreezeStartDate`) : les échéances dont la
   * date d'effet (échéance, au plus tôt aujourd'hui) l'atteint sont gelées.
   */
  freezeFrom?: Date | null;
  /**
   * Sortie du locataire enregistrée (A543, 16/12/2026) : aucune échéance projetée
   * après ce jour (une échéance le jour même l'est encore).
   */
  exitDate?: Date | null;
  /** Valeur locative cible en cas de déplafonnement (lissage informatif) */
  uncappedTargetRentHT?: number | null;
  /** Clauses particulières du bail (mêmes règles que computeRevisionProposal) */
  indexationUpOnly?: boolean | null;
  indexationFloorPct?: number | null;
  indexationCapPct?: number | null;
}

export interface RentSimulationStep {
  /** Échéance contractuelle */
  date: Date;
  /** Échéance déjà passée, due et non encore préparée */
  overdue?: boolean;
  rentBefore: number;
  rentAfter: number;
  variationPct: number;
  /** Plafond légal appliqué à cette échéance */
  legalCap: { pct: number; legalRef: string } | null;
  /** Variation cumulée depuis la dernière fixation, en % */
  cumulativeSinceFixationPct: number | null;
  /** Première échéance où le loyer dépasse +25 % de la dernière fixation */
  crossesL145_39: boolean;
}

export interface RentSimulationResult {
  steps: RentSimulationStep[];
  finalRentHT: number;
  totalVariationPct: number;
  /**
   * Franchissement du seuil +25 % (L. 145-39) — échelle mobile. `thresholdRentHT`
   * = seuil exact (fixation × 1,25, non arrondi, A443).
   */
  l145_39: { date: Date; rentHT: number; thresholdRentHT: number; lastFixationRentHT: number } | null;
  /** Lissage 10 %/an (baux commerciaux, déplafonnement) — informatif */
  smoothing: Array<{ year: number; rentHT: number }> | null;
  horizonEnd: Date;
  /** Projection arrêtée à la sortie du locataire (A543) : date de sortie, sinon null. */
  stoppedAtExit: Date | null;
}

export function clampSimulationYears(years: number): number {
  if (!Number.isFinite(years)) return 3;
  return Math.min(SIMULATION_MAX_YEARS, Math.max(SIMULATION_MIN_YEARS, Math.round(years)));
}

/**
 * Moyenne des `years` dernières variations annuelles de l'indice, au trimestre
 * du bail (sinon au dernier trimestre publié). null si l'historique manque.
 */
export function averageAnnualIndexVariation(
  indices: Array<{ quarter: number; year: number; value: number }>,
  quarter: number | null,
  years = 3,
): number | null {
  return annualIndexVariationStats(indices, quarter, years)?.pct ?? null;
}

/**
 * Moyenne des variations annuelles consécutives de l'indice (au plus `years`) ET
 * nombre de variations réellement utilisées (A544, 16/12/2026) : deux observations
 * (2025, 2026) ne donnent qu'une variation ; le libellé l'annonce tel quel.
 */
export function annualIndexVariationStats(
  indices: Array<{ quarter: number; year: number; value: number }>,
  quarter: number | null,
  years = 3,
): { pct: number; count: number } | null {
  if (indices.length === 0) return null;
  const latest = [...indices].sort((a, b) => b.year * 4 + b.quarter - (a.year * 4 + a.quarter))[0];
  const q = quarter ?? latest.quarter;
  const byYear = new Map(indices.filter((i) => i.quarter === q).map((i) => [i.year, i.value]));
  const lastYear = Math.max(...byYear.keys());
  if (!Number.isFinite(lastYear)) return null;
  const variations: number[] = [];
  for (let y = lastYear; y > lastYear - years; y--) {
    const cur = byYear.get(y);
    const prev = byYear.get(y - 1);
    if (cur == null || prev == null || prev <= 0) break;
    variations.push(cur / prev - 1);
  }
  if (variations.length === 0) return null;
  const mean = variations.reduce((s, v) => s + v, 0) / variations.length;
  return { pct: Math.round(mean * 10000) / 100, count: variations.length };
}

/** Baux commerciaux : lissage du déplafonnement applicable (informatif). */
export function isCommercialRegime(regime: IndexationRegime): boolean {
  return regime === "ECHELLE_MOBILE" || regime === "REVISION_TRIENNALE";
}

/** Trajectoire de lissage : +10 % max par an jusqu'à la valeur cible. */
export function computeSmoothingPath(startRentHT: number, targetRentHT: number, maxYears = 9): Array<{ year: number; rentHT: number }> {
  const path: Array<{ year: number; rentHT: number }> = [];
  let rent = startRentHT;
  for (let year = 1; year <= maxYears && rent < targetRentHT - 0.005; year++) {
    rent = round2(Math.min(targetRentHT, rent * (1 + SMOOTHING_ANNUAL_CAP)));
    path.push({ year, rentHT: rent });
  }
  return path;
}

/**
 * Taux fixe : équivalent annuel (en %) d'un taux appliqué selon le mode du bail
 * (A441). `PAR_REVISION` tous les 24 mois à 3 % → +1,49 %/an ; `PAR_AN` → le
 * taux lui-même. Sert à n'écrire « par an » que pour un taux annualisé.
 */
export function annualizedFixedRatePct(
  ratePct: number,
  frequencyMonths: number,
  mode: FixedRateMode | string | null | undefined,
): number {
  const freq = frequencyMonths > 0 ? frequencyMonths : 12;
  const factor = fixedRateFactor({ ratePct, revisionCount: 1, frequencyMonths: freq, mode });
  if (!(factor > 0)) return ratePct;
  return Math.round((Math.pow(factor, 12 / freq) - 1) * 10000) / 100;
}

export type SimulationStart = {
  schedule: RevisionScheduleInput;
  firstScheduleIndex: number;
  firstStepRevisionCount: number;
  firstStepDue: boolean;
};

/**
 * Point de départ de la simulation, lu dans la proposition du moteur de
 * révision (A193) : calendrier contractuel du bail et rang de la première
 * échéance à projeter.
 *  - proposition en attente : elle couvre son échéance, la projection commence
 *    à l'échéance suivante (`nextScheduledDate`) ;
 *  - échéance due non préparée (passée, ou dans la fenêtre de préparation de
 *    30 jours) : première hausse à SA date contractuelle (et non aujourd'hui),
 *    absorbant les échéances non traitées comme le moteur ;
 *  - sinon : prochaine échéance du calendrier.
 */
export function simulationStartFromProposal(
  lease: Omit<RevisionScheduleInput, "frequencyMonths">,
  proposal: Pick<RevisionProposal, "frequencyMonths" | "isDue" | "scheduledDate" | "nextScheduledDate" | "coveredScheduleCount" | "regime"> & {
    pendingRevision: unknown;
  },
): SimulationStart {
  const schedule: RevisionScheduleInput = {
    startDate: lease.startDate,
    entryDate: lease.entryDate ?? null,
    revisionDateBasis: lease.revisionDateBasis ?? null,
    revisionCustomMonth: lease.revisionCustomMonth ?? null,
    revisionCustomDay: lease.revisionCustomDay ?? null,
    frequencyMonths: proposal.frequencyMonths > 0 ? proposal.frequencyMonths : 12,
  };
  const due = !proposal.pendingRevision && proposal.isDue && proposal.scheduledDate;
  const target = due ? proposal.scheduledDate : (proposal.nextScheduledDate ?? proposal.scheduledDate);
  const firstScheduleIndex = target ? Math.max(0, getCoveredScheduleIndex(schedule, target)) : 0;
  const firstStepRevisionCount =
    due && proposal.regime !== "LOI_1989" ? Math.max(1, proposal.coveredScheduleCount ?? 1) : 1;
  return { schedule, firstScheduleIndex, firstStepRevisionCount, firstStepDue: Boolean(due) };
}

export function simulateRentIndexation(input: RentSimulationInput): RentSimulationResult {
  const years = clampSimulationYears(input.years);
  const today = startOfDay(input.now);
  const horizonEnd = addMonthsClamped(today, years * 12);
  const freq = input.frequencyMonths > 0 ? input.frequencyMonths : 12;
  const periodYears = freq / 12;
  const fixation = input.lastFixationRentHT && input.lastFixationRentHT > 0 ? input.lastFixationRentHT : null;
  // Seuil exact, pour information : la décision passe par la règle unique du moteur (A443).
  const thresholdRentHT = fixation ? fixation * (1 + L145_39_THRESHOLD) : null;
  const isFixedRate = input.indexType === "POURCENTAGE_FIXE";

  const steps: RentSimulationStep[] = [];
  let rent = input.startRentHT;
  let l145: RentSimulationResult["l145_39"] = null;
  const schedule: RevisionScheduleInput = { ...input.schedule, frequencyMonths: freq };
  let k = Math.max(0, input.firstScheduleIndex);
  // A543 : le bail s'arrête à la sortie du locataire ; rien n'est projeté au-delà.
  const exitDay = input.exitDate ? startOfDay(input.exitDate) : null;
  let stoppedAtExit: Date | null = null;

  for (let guard = 0; guard < 200; guard++, k++) {
    const date = getScheduleDate(schedule, k);
    if (date.getTime() > horizonEnd.getTime()) break;
    if (exitDay && startOfDay(date).getTime() > exitDay.getTime()) {
      stoppedAtExit = input.exitDate ?? null;
      break;
    }
    const isFirst = k === Math.max(0, input.firstScheduleIndex);
    const overdue = date.getTime() < today.getTime();
    // Échéance passée : seule la première, due et non préparée, est projetée (à sa date
    // contractuelle) ; les autres échéances passées sont ignorées.
    if (overdue && !(isFirst && input.firstStepDue)) continue;
    const revisionCount = isFirst ? Math.max(1, input.firstStepRevisionCount ?? 1) : 1;
    const effective = overdue ? today : date;
    const stepFrozen =
      Boolean(input.frozen) || (input.freezeFrom != null && effective.getTime() >= startOfDay(input.freezeFrom).getTime());
    let factor = stepFrozen
      ? 1
      : isFixedRate
        ? fixedRateFactor({
            ratePct: input.annualVariationPct,
            revisionCount,
            frequencyMonths: freq,
            mode: input.fixedRateMode,
          })
        : Math.pow(1 + input.annualVariationPct / 100, periodYears * revisionCount);
    let legalCap: RentSimulationStep["legalCap"] = null;
    let legalCeiling: number | null = null;
    if (!stepFrozen && !isFixedRate && input.baseQuarter) {
      const refYear = getApplicableIndexYear(input.indexType, input.baseQuarter, date);
      const cap = getLegalIndexCap(input.indexType, input.baseQuarter, refYear, {
        territory: input.territory,
        tenantIsSme: input.tenantIsSme,
      });
      const maxFactor = cap ? Math.pow(1 + cap.maxAnnualVariationPct / 100, periodYears * revisionCount) : null;
      legalCeiling = maxFactor;
      if (cap && maxFactor !== null && factor > maxFactor) {
        factor = maxFactor;
        legalCap = { pct: cap.maxAnnualVariationPct, legalRef: cap.legalRef };
      }
    }
    if (!stepFrozen) {
      factor = applyContractualIndexationClauses({
        regime: input.regime,
        factor,
        revisionCount,
        legalCeiling,
        upOnly: input.indexationUpOnly,
        floorPct: input.indexationFloorPct,
        capPct: input.indexationCapPct,
      }).factor;
    }
    const rentAfter = round2(rent * factor);
    const crosses =
      input.regime === "ECHELLE_MOBILE" && fixation !== null && l145 === null && exceedsL145_39Threshold(rentAfter, fixation);
    if (crosses && fixation !== null && thresholdRentHT !== null) {
      l145 = { date, rentHT: rentAfter, thresholdRentHT, lastFixationRentHT: fixation };
    }
    steps.push({
      date,
      ...(overdue ? { overdue: true } : {}),
      rentBefore: rent,
      rentAfter,
      variationPct: Math.round((factor - 1) * 10000) / 100,
      legalCap,
      cumulativeSinceFixationPct: fixation ? Math.round((rentAfter / fixation - 1) * 10000) / 100 : null,
      crossesL145_39: crosses,
    });
    rent = rentAfter;
  }

  const target = input.uncappedTargetRentHT ?? null;
  const smoothing =
    isCommercialRegime(input.regime) && target !== null && target > input.startRentHT
      ? computeSmoothingPath(input.startRentHT, target)
      : null;

  return {
    steps,
    finalRentHT: rent,
    totalVariationPct: input.startRentHT > 0 ? Math.round((rent / input.startRentHT - 1) * 10000) / 100 : 0,
    l145_39: l145,
    smoothing,
    horizonEnd,
    stoppedAtExit,
  };
}
