// Helpers de calcul et constantes pour les révisions de loyer — pas de "use server".

import { prisma } from "@/lib/prisma";
import type { IndexType, LeaseType, Prisma } from "@/generated/prisma/client";

/** Client Prisma, soit global soit un client de transaction. */
type PrismaLike = typeof prisma | Prisma.TransactionClient;

export const INDEX_ALERT_THRESHOLD_PCT: Record<string, number> = {
  IRL: 10,   // IRL varie rarement au-delà de 5-6% par an hors période exceptionnelle
  ILC: 15,   // ILC suit davantage l'inflation des commerces
  ILAT: 15,  // ILAT similaire à ILC
  ICC: 20,   // ICC (coût construction) peut varier plus fortement
};

export const HABITATION_LEASE_TYPES: ReadonlySet<LeaseType> = new Set([
  "HABITATION",
  "MEUBLE",
  "ETUDIANT",
  "MOBILITE",
  "COLOCATION",
]);

export function isHabitationLeaseType(leaseType: LeaseType | string | null | undefined): boolean {
  return Boolean(leaseType && HABITATION_LEASE_TYPES.has(leaseType as LeaseType));
}

export function addYears(date: Date, years: number): Date {
  const next = new Date(date);
  next.setFullYear(next.getFullYear() + years);
  return next;
}

export function isRecoverableHabitationRevision(effectiveDate: Date, today = new Date()): boolean {
  return effectiveDate <= today && addYears(effectiveDate, 1) >= today;
}

export function calculateNewRent(
  currentRentHT: number,
  baseIndexValue: number,
  newIndexValue: number,
  indexType?: string
): number {
  if (baseIndexValue <= 0) return currentRentHT;
  const newRent = currentRentHT * (newIndexValue / baseIndexValue);
  const rounded = Math.round(newRent * 100) / 100;

  // Guard anti-données-aberrantes : variation max ±50% sur une révision
  const maxRent = currentRentHT * 1.5;
  const minRent = Math.max(1, currentRentHT * 0.5);
  if (rounded > maxRent || rounded < minRent) {
    console.error(
      `[calculateNewRent] Variation anormale (>${50}%) — type: ${indexType ?? "?"}, loyer actuel: ${currentRentHT}, calculé: ${rounded}. Plafonné.`
    );
    return rounded > maxRent ? Math.round(maxRent * 100) / 100 : Math.round(minRent * 100) / 100;
  }

  // Alerte métier : variation au-delà du seuil habituel pour ce type d'indice
  const alertPct = indexType ? (INDEX_ALERT_THRESHOLD_PCT[indexType] ?? 20) : 20;
  const variationPct = ((newIndexValue - baseIndexValue) / baseIndexValue) * 100;
  if (Math.abs(variationPct) > alertPct) {
    console.error(
      `[calculateNewRent] Alerte variation ${indexType ?? "indice"} inhabituelle : ${variationPct.toFixed(2)}% (seuil alerte: ${alertPct}%). Vérifier la cohérence des indices INSEE.`
    );
  }

  return rounded;
}

export async function getLatestIndex(indexType: IndexType): Promise<{
  value: number;
  year: number;
  quarter: number;
} | null> {
  const index = await prisma.inseeIndex.findFirst({
    where: { indexType },
    orderBy: [{ year: "desc" }, { quarter: "desc" }],
  });
  if (!index) return null;
  return { value: index.value, year: index.year, quarter: index.quarter };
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

/** Parse un trimestre de référence "T3 2024" → { quarter: 3, year: 2024 } */
export function parseBaseIndexQuarter(baseIndexQuarter: string | null): { quarter: number; year: number } | null {
  if (!baseIndexQuarter) return null;
  const match = baseIndexQuarter.match(/T(\d)\s*(\d{4})/);
  if (!match) return null;
  return { quarter: parseInt(match[1]), year: parseInt(match[2]) };
}


export function getRevisionAnchorDate(
  startDate: Date,
  entryDate: Date | null,
  revisionDateBasis: string | null,
  customMonth: number | null,
  customDay: number | null,
): Date {
  switch (revisionDateBasis) {
    case "DATE_ENTREE":
      return entryDate ?? startDate;
    case "PREMIER_JANVIER": {
      const year = startDate.getFullYear() + 1;
      return new Date(year, 0, 1);
    }
    case "DATE_PERSONNALISEE": {
      const m = (customMonth ?? 1) - 1;
      const d = customDay ?? 1;
      const custom = new Date(startDate.getFullYear(), m, d);
      if (custom <= startDate) custom.setFullYear(custom.getFullYear() + 1);
      return custom;
    }
    case "DATE_SIGNATURE":
    default:
      return startDate;
  }
}

/** Ajoute n mois en restant sur le dernier jour du mois si besoin (31/01 + 1 mois → 28/02). */
export function addMonthsClamped(date: Date, months: number): Date {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1, date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds());
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(date.getDate(), lastDay));
  return target;
}

/** k-ième échéance de révision du calendrier du bail (k = 0 → première révision). */
function revisionScheduleDate(
  anchor: Date,
  frequencyMonths: number,
  revisionDateBasis: string | null | undefined,
  k: number,
): Date {
  // PREMIER_JANVIER / DATE_PERSONNALISEE : l'ancre est la 1re révision.
  // DATE_SIGNATURE / DATE_ENTREE : 1re révision = ancre + fréquence.
  const offset = revisionDateBasis === "PREMIER_JANVIER" || revisionDateBasis === "DATE_PERSONNALISEE" ? 0 : 1;
  return addMonthsClamped(anchor, (k + offset) * frequencyMonths);
}

/**
 * Prochaine échéance de révision, calée sur les dates anniversaires du bail.
 *
 * Une révision enregistrée couvre l'échéance la plus proche de sa date d'effet
 * (une révision saisie en retard ou en avance — reprise de données, rattrapage —
 * ne décale donc pas le calendrier). La prochaine échéance est la suivante.
 */
export function getNextRevisionDate(
  startDate: Date,
  frequencyMonths: number,
  lastRevisionDate?: Date | null,
  entryDate?: Date | null,
  revisionDateBasis?: string | null,
  customMonth?: number | null,
  customDay?: number | null,
): Date {
  const freq = frequencyMonths > 0 ? frequencyMonths : 12;
  const anchor = getRevisionAnchorDate(startDate, entryDate ?? null, revisionDateBasis ?? null, customMonth ?? null, customDay ?? null);
  const first = revisionScheduleDate(anchor, freq, revisionDateBasis, 0);
  if (!lastRevisionDate || lastRevisionDate.getTime() < first.getTime()) {
    // Révision antérieure à la 1re échéance : on garde la 1re si elle est plus
    // proche de l'échéance suivante que de la date de début, sinon elle est couverte.
    if (!lastRevisionDate) return first;
    const half = (first.getTime() - startDate.getTime()) / 2;
    return first.getTime() - lastRevisionDate.getTime() <= half
      ? revisionScheduleDate(anchor, freq, revisionDateBasis, 1)
      : first;
  }

  // Échéance couverte = la plus proche de la révision (égalité → la plus ancienne).
  let k = 0;
  while (revisionScheduleDate(anchor, freq, revisionDateBasis, k + 1).getTime() <= lastRevisionDate.getTime()) k++;
  const before = revisionScheduleDate(anchor, freq, revisionDateBasis, k);
  const after = revisionScheduleDate(anchor, freq, revisionDateBasis, k + 1);
  const covered = lastRevisionDate.getTime() - before.getTime() <= after.getTime() - lastRevisionDate.getTime() ? k : k + 1;
  return revisionScheduleDate(anchor, freq, revisionDateBasis, covered + 1);
}

/**
 * Échéance à traiter maintenant : la plus récente échéance non couverte qui
 * tombe avant `horizon`. Les échéances manquées plus anciennes sont absorbées
 * (une seule révision, calculée sur l'indice de la dernière échéance).
 * Retourne null si la prochaine échéance est après l'horizon.
 */
export function getDueRevisionDate(
  nextRevisionDate: Date,
  frequencyMonths: number,
  horizon: Date,
): Date | null {
  if (nextRevisionDate.getTime() > horizon.getTime()) return null;
  const freq = frequencyMonths > 0 ? frequencyMonths : 12;
  let due = nextRevisionDate;
  let k = 1;
  for (;;) {
    const candidate = addMonthsClamped(nextRevisionDate, k * freq);
    if (candidate.getTime() > horizon.getTime()) return due;
    due = candidate;
    k++;
  }
}

/** Délai de publication INSEE après la fin du trimestre (jours, approximatif). */
const INDEX_PUBLICATION_LAG_DAYS: Record<string, number> = {
  IRL: 20, // mi-mois suivant le trimestre
  ILC: 80, // ~3e semaine du 3e mois suivant
  ILAT: 80,
  ICC: 80,
};

/**
 * Année de l'indice applicable à une révision : le trimestre de référence `quarter`
 * le plus récent déjà publié à la date de révision.
 */
export function getApplicableIndexYear(indexType: string, quarter: number, revisionDate: Date): number {
  const lag = INDEX_PUBLICATION_LAG_DAYS[indexType] ?? 80;
  let year = revisionDate.getFullYear();
  for (;;) {
    const quarterEnd = new Date(year, quarter * 3, 0); // dernier jour du trimestre
    const published = new Date(quarterEnd.getTime() + lag * 86_400_000);
    if (published.getTime() <= revisionDate.getTime()) return year;
    year--;
  }
}

// ── Rattrapage chaîné année par année ──────────────────────────────────

export interface ChainStep {
  year: number;
  quarter: number;
  fromIndex: number;
  toIndex: number;
  rentBefore: number;
  rentAfter: number;
  effectiveDate: string; // ISO
}

export interface CatchUpResult {
  steps: ChainStep[];
  finalRent: number;
  finalIndexValue: number;
  formulaSummary: string;
}

export interface LeaseIndexationOverview {
  isIndexed: boolean;
  indexType: IndexType | null;
  currentRentHT: number;
  baseIndexValue: number | null;
  baseIndexQuarter: string | null;
  revisionFrequency: number | null;
  nextRevisionDate: string | null;
  statusLabel: string;
  statusVariant: "destructive" | "warning" | "default" | "secondary" | "outline";
  missedRevisions: number;
  pendingRevision: {
    id: string;
    effectiveDate: string;
    newRentHT: number;
    formula: string | null;
  } | null;
  lastValidatedRevisionDate: string | null;
  referenceIndexValue: number | null;
  referenceIndexQuarter: string | null;
  referenceIndexYear: number | null;
  estimatedNewRentHT: number | null;
  formula: string | null;
  canGenerateRevision: boolean;
  canCatchUp: boolean;
  blockReason: string | null;
  legalNote: string | null;
}

export function getMissedRevisionsCount(
  startDate: Date,
  revisionFrequency: number,
  lastRevisionDate?: Date | null,
  entryDate?: Date | null,
  revisionDateBasis?: string | null,
  customMonth?: number | null,
  customDay?: number | null,
): number {
  const now = new Date();
  const nextDate = getNextRevisionDate(
    startDate,
    revisionFrequency,
    lastRevisionDate ?? undefined,
    entryDate,
    revisionDateBasis,
    customMonth,
    customDay,
  );
  if (nextDate > now) return 0;

  let count = 0;
  const cursor = new Date(nextDate);
  while (cursor <= now) {
    count++;
    cursor.setMonth(cursor.getMonth() + revisionFrequency);
  }
  return count;
}

export function getRevisionStatus(nextDate: Date): {
  label: string;
  variant: "destructive" | "warning" | "default" | "secondary";
} {
  const now = new Date();
  const diffDays = Math.ceil((nextDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) return { label: `En retard de ${Math.abs(diffDays)} j`, variant: "destructive" };
  if (diffDays <= 30) return { label: `Dans ${diffDays} j`, variant: "warning" };
  if (diffDays <= 90) return { label: `Dans ${diffDays} j`, variant: "secondary" };
  return { label: `Dans ${diffDays} j`, variant: "default" };
}

export function findClosestIndex(
  candidates: Array<{ value: number; year: number; quarter: number }>,
  targetValue: number
): { year: number; quarter: number } | null {
  if (candidates.length === 0) return null;

  let bestMatch = candidates[0];
  let bestDiff = Math.abs(candidates[0].value - targetValue);

  for (const c of candidates) {
    const diff = Math.abs(c.value - targetValue);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestMatch = c;
    }
  }

  // Tolérance : l'écart doit être < 5% de la valeur
  if (bestDiff / targetValue > 0.05) return null;
  return { year: bestMatch.year, quarter: bestMatch.quarter };
}

/**
 * Lors de la validation d'une révision de loyer, rote les paliers (RentStep)
 * du bail pour que l'historique reste cohérent avec le `currentRentHT` mis
 * à jour :
 *  - clôture le palier actif (celui qui couvre `effectiveDate`) en lui
 *    posant un `endDate = effectiveDate - 1 jour`
 *  - crée un nouveau palier `startDate = effectiveDate, endDate = null,
 *    rentHT = newRentHT`
 *
 * Sans cette rotation, `computeRentForPeriod` (invoice-shared.ts) lit
 * d'abord les paliers et retourne leur montant obsolète, ignorant la
 * révision stockée dans `currentRentHT`.
 *
 * Idempotent : si aucun palier n'existe sur le bail, ne fait rien
 * (le fallback `currentRentHT` dans `computeRentForPeriod` suffit).
 * Si un palier commence déjà exactement à `effectiveDate` avec le même
 * `rentHT`, ne fait rien non plus (évite les doublons sur double-validation).
 */
export async function rotateRentStepsForRevision(
  tx: PrismaLike,
  leaseId: string,
  effectiveDate: Date,
  newRentHT: number,
  revisionLabel: string
): Promise<void> {
  const existingSteps = await tx.leaseRentStep.findMany({
    where: { leaseId },
    orderBy: [{ startDate: "asc" }],
  });

  if (existingSteps.length === 0) return;

  // Doublon ? Un palier démarre déjà à cette date avec ce montant.
  const already = existingSteps.find(
    (s) =>
      s.startDate.getTime() === effectiveDate.getTime() &&
      Math.abs(s.rentHT - newRentHT) < 0.005,
  );
  if (already) return;

  // Palier actif : celui dont [startDate, endDate ou null] contient la veille
  // de la révision (donc qui s'étend jusqu'au jour de la révision inclus).
  const activeStep = existingSteps.find(
    (s) =>
      s.startDate.getTime() < effectiveDate.getTime() &&
      (s.endDate === null || s.endDate.getTime() >= effectiveDate.getTime()),
  );

  const dayBefore = new Date(effectiveDate.getTime() - 86_400_000);

  if (activeStep) {
    await tx.leaseRentStep.update({
      where: { id: activeStep.id },
      data: { endDate: dayBefore },
    });
  }

  const nextPosition = existingSteps.reduce((max, s) => Math.max(max, s.position), 0) + 1;

  await tx.leaseRentStep.create({
    data: {
      leaseId,
      label: revisionLabel,
      startDate: effectiveDate,
      endDate: null,
      rentHT: newRentHT,
      position: nextPosition,
    },
  });
}
