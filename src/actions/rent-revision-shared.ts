// Helpers de révision de loyer — pas de "use server".
//
// Le calcul d'une révision (calendrier, indice, plafonds, blocages) est
// centralisé dans le service pur src/lib/rent-revision-proposal.ts
// (`computeRevisionProposal`). Ce module ré-exporte ses primitives et garde
// les helpers d'écriture (rotation des paliers) et de contrôle de cohérence.

import type { IndexType, LeaseType, Prisma, RevisionStatus } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  LOI_1989_LEASE_TYPES,
  addMonthsClamped,
  getApplicableIndexYear,
  getCoveredScheduleIndex,
  getScheduleDate,
  getScheduleSituation,
  parseIndexQuarter,
  resolveIndexationRegime,
  isEffectOnRequestRegime,
  type RevisionAlert,
  type RevisionBlockCode,
} from "@/lib/rent-revision-proposal";

export {
  addMonthsClamped,
  getApplicableIndexYear,
  getRevisionAnchorDate,
  getEffectiveRevisionFrequency,
  INDEX_ALERT_THRESHOLD_PCT,
} from "@/lib/rent-revision-proposal";

/** Client Prisma, soit global soit un client de transaction. */
type PrismaLike = typeof prisma | Prisma.TransactionClient;

/** @deprecated Utiliser resolveIndexationRegime (régime explicite du bail). */
export const HABITATION_LEASE_TYPES: ReadonlySet<LeaseType> = LOI_1989_LEASE_TYPES;

/** Type de bail relevant par défaut de la loi de 1989 (régime non explicite). */
export function isHabitationLeaseType(leaseType: LeaseType | string | null | undefined): boolean {
  return resolveIndexationRegime({ leaseType }) === "LOI_1989";
}

/** Parse un trimestre "T3 2024" → { quarter: 3, year: 2024 } (format strict). */
export function parseBaseIndexQuarter(baseIndexQuarter: string | null): { quarter: number; year: number } | null {
  return parseIndexQuarter(baseIndexQuarter);
}

/** Récupère l'indice pour un trimestre de référence précis (ex: T3 de l'année cible) */
export async function getIndexForReferenceQuarter(
  indexType: IndexType,
  referenceQuarter: number,
  targetYear: number
): Promise<{ value: number; year: number; quarter: number } | null> {
  const index = await prisma.inseeIndex.findFirst({
    where: { indexType, quarter: referenceQuarter, year: targetYear },
  });
  if (!index) return null;
  return { value: index.value, year: index.year, quarter: index.quarter };
}

function scheduleFor(
  startDate: Date,
  frequencyMonths: number,
  entryDate?: Date | null,
  revisionDateBasis?: string | null,
  customMonth?: number | null,
  customDay?: number | null,
) {
  return {
    startDate,
    entryDate: entryDate ?? null,
    revisionDateBasis: revisionDateBasis ?? null,
    revisionCustomMonth: customMonth ?? null,
    revisionCustomDay: customDay ?? null,
    frequencyMonths: frequencyMonths > 0 ? frequencyMonths : 12,
  };
}

/**
 * Prochaine échéance de révision, calée sur les dates anniversaires du bail.
 *
 * `lastCoveredDate` est l'échéance couverte par la dernière révision
 * (`scheduledDate`, à défaut sa date d'effet) : la dernière échéance
 * antérieure ou égale (+31 j de tolérance) est considérée couverte (C1 : une
 * révision traitée en retard ne fait pas sauter l'échéance suivante).
 */
export function getNextRevisionDate(
  startDate: Date,
  frequencyMonths: number,
  lastCoveredDate?: Date | null,
  entryDate?: Date | null,
  revisionDateBasis?: string | null,
  customMonth?: number | null,
  customDay?: number | null,
): Date {
  const schedule = scheduleFor(startDate, frequencyMonths, entryDate, revisionDateBasis, customMonth, customDay);
  const covered = lastCoveredDate ? getCoveredScheduleIndex(schedule, lastCoveredDate) : -1;
  return getScheduleDate(schedule, covered + 1);
}

/**
 * Échéance à traiter maintenant : la plus récente échéance non couverte qui
 * tombe avant `horizon` (les plus anciennes sont absorbées). null si la
 * prochaine échéance est après l'horizon.
 */
export function getDueRevisionDate(
  nextRevisionDate: Date,
  frequencyMonths: number,
  horizon: Date,
): Date | null {
  if (nextRevisionDate.getTime() > horizon.getTime()) return null;
  const freq = frequencyMonths > 0 ? frequencyMonths : 12;
  let due = nextRevisionDate;
  for (let k = 1; ; k++) {
    const candidate = addMonthsClamped(nextRevisionDate, k * freq);
    if (candidate.getTime() > horizon.getTime()) return due;
    due = candidate;
  }
}

/**
 * Échéance de révision à traiter et trimestre d'indice applicable (aperçu
 * historique de /indices). Préférer computeRevisionProposal.
 */
export function resolveRevisionTarget(input: {
  leaseType: string | null | undefined;
  indexType: string;
  baseIndexQuarter: string | null;
  nextRevisionDate: Date;
  revisionFrequency: number;
  now?: Date;
}): {
  targetDate: Date;
  effectiveDate: Date;
  reference: { quarter: number; year: number } | null;
} {
  const now = input.now ?? new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const due = getDueRevisionDate(input.nextRevisionDate, input.revisionFrequency, now);
  const targetDate = due ?? input.nextRevisionDate;
  const regime = resolveIndexationRegime({ leaseType: input.leaseType });
  const effectiveDate = isEffectOnRequestRegime(regime) && targetDate < today ? today : targetDate;
  const base = parseBaseIndexQuarter(input.baseIndexQuarter);
  if (!base) return { targetDate, effectiveDate, reference: null };
  const year = getApplicableIndexYear(input.indexType, base.quarter, targetDate);
  return {
    targetDate,
    effectiveDate,
    reference: year > base.year ? { quarter: base.quarter, year } : null,
  };
}

export interface LeaseIndexationOverview {
  isIndexed: boolean;
  indexType: IndexType | null;
  /** Régime d'indexation effectif (explicite ou déduit du type de bail) */
  regime: string | null;
  regimeIsExplicit: boolean;
  currentRentHT: number;
  baseIndexValue: number | null;
  baseIndexQuarter: string | null;
  initialIndexValue: number | null;
  initialIndexQuarter: string | null;
  revisionFrequency: number | null;
  /** Date d'effet de la révision à préparer (ou de la prochaine échéance) */
  nextRevisionDate: string | null;
  /** Échéance contractuelle couverte par la révision à préparer */
  scheduledDate: string | null;
  statusLabel: string;
  statusVariant: "destructive" | "warning" | "default" | "secondary" | "outline";
  missedRevisions: number;
  pendingRevision: {
    id: string;
    effectiveDate: string;
    scheduledDate: string | null;
    newRentHT: number;
    formula: string | null;
    /** Loyer du bail modifié depuis la proposition (validation refusée) */
    isStale: boolean;
  } | null;
  lastValidatedRevisionDate: string | null;
  referenceIndexValue: number | null;
  referenceIndexQuarter: string | null;
  referenceIndexYear: number | null;
  estimatedNewRentHT: number | null;
  formula: string | null;
  canGenerateRevision: boolean;
  /** Message du motif de blocage (null si la révision peut être préparée) */
  blockReason: string | null;
  blockCode: RevisionBlockCode | null;
  alerts: RevisionAlert[];
  legalNote: string | null;
  lastRevisionCheckAt: string | null;
  lastRevisionCheckError: string | null;
}

/** Nombre d'échéances non couvertes à ce jour (M2 : calendrier sans dérive de fin de mois). */
export function getMissedRevisionsCount(
  startDate: Date,
  revisionFrequency: number,
  lastCoveredDate?: Date | null,
  entryDate?: Date | null,
  revisionDateBasis?: string | null,
  customMonth?: number | null,
  customDay?: number | null,
  now: Date = new Date(),
): number {
  const schedule = scheduleFor(startDate, revisionFrequency, entryDate, revisionDateBasis, customMonth, customDay);
  const revisions: Array<{ status: RevisionStatus; scheduledDate: Date | null; effectiveDate: Date }> = lastCoveredDate
    ? [{ status: "VALIDEE", scheduledDate: lastCoveredDate, effectiveDate: lastCoveredDate }]
    : [];
  return getScheduleSituation(schedule, revisions, now).uncoveredCount;
}

export function getRevisionStatus(nextDate: Date, now: Date = new Date()): {
  label: string;
  variant: "destructive" | "warning" | "default" | "secondary";
} {
  const diffDays = Math.ceil((nextDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) return { label: `En retard de ${Math.abs(diffDays)} j`, variant: "destructive" };
  if (diffDays <= 30) return { label: `Dans ${diffDays} j`, variant: "warning" };
  if (diffDays <= 90) return { label: `Dans ${diffDays} j`, variant: "secondary" };
  return { label: `Dans ${diffDays} j`, variant: "default" };
}

/**
 * Lors de la validation d'une révision de loyer, rote les paliers (RentStep)
 * du bail pour que l'historique reste cohérent avec le `currentRentHT` mis
 * à jour :
 *  - clôture le palier actif (celui qui couvre `effectiveDate`) en lui
 *    posant un `endDate = effectiveDate - 1 jour`
 *  - crée un nouveau palier `startDate = effectiveDate, rentHT = newRentHT`,
 *    borné à la veille du prochain palier contractuel futur s'il en existe
 *    un (ouvert sinon) ;
 *  - indexe les paliers futurs (startDate >= effectiveDate) par le même
 *    coefficient que la révision.
 *
 * Choix d'indexation des paliers futurs : un palier contractuel (loyer
 * progressif, fin de franchise partielle…) est exprimé dans la valeur de
 * l'indice de base du bail. La clause d'indexation s'applique au loyer
 * quel que soit le palier : quand le palier futur démarrera, son montant
 * doit donc intégrer les révisions intervenues entre-temps. On applique le
 * coefficient de la révision (`newRentHT / loyer avant révision`) plutôt
 * que d'écraser ces paliers par un palier ouvert, ce qui effaçait les
 * hausses / baisses prévues au bail. Les révisions suivantes, calculées sur
 * le loyer alors en vigueur, cumulent naturellement les coefficients.
 * Le coefficient n'est pas appliqué si le loyer avant révision est nul ou
 * inconnu (palier de franchise à 0 € notamment) : les paliers futurs sont
 * alors conservés tels quels.
 *
 * `previousRentHT` (optionnel) est le loyer de base de la révision ; à
 * défaut on prend le montant du palier actif.
 *
 * Sans cette rotation, `computeRentForPeriod` (src/lib/rent-period.ts) lit
 * d'abord les paliers et retourne leur montant obsolète.
 *
 * Idempotent : si aucun palier n'existe sur le bail, ne fait rien
 * (la chaîne des révisions dans `computeRentForPeriod` suffit).
 * Si un palier commence déjà exactement à `effectiveDate` avec le même
 * `rentHT`, ne fait rien non plus (évite les doublons sur double-validation).
 */
export async function rotateRentStepsForRevision(
  tx: PrismaLike,
  leaseId: string,
  effectiveDate: Date,
  newRentHT: number,
  revisionLabel: string,
  previousRentHT?: number
): Promise<void> {
  const existingSteps = await tx.leaseRentStep.findMany({
    where: { leaseId },
    orderBy: [{ startDate: "asc" }],
  });

  if (existingSteps.length === 0) return;

  // Tri défensif par startDate (l'ordre `position` n'est qu'un ordre
  // d'affichage et ne doit jamais servir au calcul).
  const steps = [...existingSteps].sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  const effectiveTime = effectiveDate.getTime();

  // Doublon ? Un palier démarre déjà à cette date avec ce montant.
  const already = steps.find(
    (s) =>
      s.startDate.getTime() === effectiveTime &&
      Math.abs(s.rentHT - newRentHT) < 0.005,
  );
  if (already) return;

  const dayBefore = new Date(effectiveTime - 86_400_000);

  // Palier actif : celui dont [startDate, endDate ou null] contient la veille
  // de la révision. S'il court au-delà, il est clôturé à cette veille.
  const activeStep = steps.find(
    (s) =>
      s.startDate.getTime() < effectiveTime &&
      (s.endDate === null || s.endDate.getTime() >= dayBefore.getTime()),
  );

  // Paliers contractuels futurs : démarrent à la date d'effet ou après.
  const futureSteps = steps.filter((s) => s.startDate.getTime() >= effectiveTime);
  const nextFutureStep = futureSteps[0] ?? null;

  const baseRent = previousRentHT ?? activeStep?.rentHT ?? null;
  const coefficient = baseRent && baseRent > 0 ? newRentHT / baseRent : null;

  if (activeStep && (activeStep.endDate === null || activeStep.endDate.getTime() > dayBefore.getTime())) {
    await tx.leaseRentStep.update({
      where: { id: activeStep.id },
      data: { endDate: dayBefore },
    });
  }

  // Un palier futur démarre exactement à la date d'effet : il porte déjà la
  // période révisée, son indexation ci-dessous suffit (pas de palier vide).
  if (!nextFutureStep || nextFutureStep.startDate.getTime() > effectiveTime) {
    const nextPosition = steps.reduce((max, s) => Math.max(max, s.position), 0) + 1;
    await tx.leaseRentStep.create({
      data: {
        leaseId,
        label: revisionLabel,
        startDate: effectiveDate,
        endDate: nextFutureStep
          ? new Date(nextFutureStep.startDate.getTime() - 86_400_000)
          : null,
        rentHT: newRentHT,
        position: nextPosition,
      },
    });
  }

  if (coefficient !== null) {
    for (const step of futureSteps) {
      await tx.leaseRentStep.update({
        where: { id: step.id },
        data: { rentHT: Math.round(step.rentHT * coefficient * 100) / 100 },
      });
    }
  }
}

// ── Contrôle de cohérence des révisions ─────────────────────────────────

export interface RevisionIntegrityInput {
  currentRentHT: number;
  indexType: string | null;
  baseIndexValue: number | null;
  baseIndexQuarter: string | null;
  revisionFrequency: number | null;
  /** Révisions validées, tout ordre */
  revisions: {
    effectiveDate: Date;
    previousRentHT: number;
    newRentHT: number;
    newIndexValue: number;
    formula: string | null;
  }[];
  /** Indices INSEE du type du bail */
  indices: { quarter: number; year: number; value: number }[];
}

export interface RevisionIntegrityIssue {
  code:
    | "BASE_INDEX_MISSING"
    | "BASE_INDEX_MISMATCH"
    | "RENT_MISMATCH"
    | "LAST_INDEX_MISMATCH"
    | "CHAIN_BROKEN"
    | "DUPLICATE_REVISION"
    | "INDEX_NOT_PUBLISHED";
  message: string;
}

const EPS_RENT = 0.011;
const EPS_INDEX = 0.005;
const fmtDate = (d: Date) => d.toLocaleDateString("fr-FR");

/**
 * Vérifie la cohérence de l'indexation d'un bail : indice de base conforme
 * à l'INSEE, loyer actuel = dernière révision, historique chaîné, pas de
 * doublon, pas d'indice utilisé avant sa publication.
 */
export function checkRevisionIntegrity(input: RevisionIntegrityInput): RevisionIntegrityIssue[] {
  const issues: RevisionIntegrityIssue[] = [];
  if (!input.indexType || input.indexType === "POURCENTAGE_FIXE") return issues;

  const base = parseBaseIndexQuarter(input.baseIndexQuarter);
  if (input.baseIndexValue == null || !base) {
    issues.push({ code: "BASE_INDEX_MISSING", message: "Indice ou trimestre de référence non renseigné" });
  } else {
    const official = input.indices.find((i) => i.quarter === base.quarter && i.year === base.year);
    if (official && Math.abs(official.value - input.baseIndexValue) > EPS_INDEX) {
      issues.push({
        code: "BASE_INDEX_MISMATCH",
        message: `Indice de base ${input.baseIndexValue} ≠ valeur INSEE ${input.indexType} T${base.quarter} ${base.year} (${official.value})`,
      });
    }
  }

  const revisions = [...input.revisions].sort((a, b) => a.effectiveDate.getTime() - b.effectiveDate.getTime());
  const last = revisions[revisions.length - 1];
  if (last) {
    if (Math.abs(last.newRentHT - input.currentRentHT) > EPS_RENT) {
      issues.push({
        code: "RENT_MISMATCH",
        message: `Loyer actuel ${input.currentRentHT.toFixed(2)} ≠ dernière révision du ${fmtDate(last.effectiveDate)} (${last.newRentHT.toFixed(2)})`,
      });
    }
    if (input.baseIndexValue != null && Math.abs(last.newIndexValue - input.baseIndexValue) > EPS_INDEX) {
      issues.push({
        code: "LAST_INDEX_MISMATCH",
        message: `Indice de base ${input.baseIndexValue} ≠ indice de la dernière révision (${last.newIndexValue})`,
      });
    }
  }

  const freq = input.revisionFrequency && input.revisionFrequency > 0 ? input.revisionFrequency : 12;
  const minGapMs = (freq - 2) * 30 * 86_400_000;
  for (let i = 1; i < revisions.length; i++) {
    const prev = revisions[i - 1];
    const cur = revisions[i];
    if (Math.abs(cur.previousRentHT - prev.newRentHT) > EPS_RENT) {
      issues.push({
        code: "CHAIN_BROKEN",
        message: `Révision du ${fmtDate(cur.effectiveDate)} part de ${cur.previousRentHT.toFixed(2)} au lieu de ${prev.newRentHT.toFixed(2)}`,
      });
    }
    if (cur.effectiveDate.getTime() - prev.effectiveDate.getTime() < minGapMs) {
      issues.push({
        code: "DUPLICATE_REVISION",
        message: `Révisions rapprochées le ${fmtDate(prev.effectiveDate)} et le ${fmtDate(cur.effectiveDate)}`,
      });
    }
  }

  for (const r of revisions) {
    const m = r.formula?.match(/\[T([1-4]) (\d{4})\]/);
    if (!m) continue;
    const quarter = Number(m[1]);
    const year = Number(m[2]);
    if (getApplicableIndexYear(input.indexType, quarter, r.effectiveDate) < year) {
      issues.push({
        code: "INDEX_NOT_PUBLISHED",
        message: `Révision du ${fmtDate(r.effectiveDate)} utilise T${quarter} ${year}, non publié à cette date`,
      });
    }
  }

  return issues;
}
