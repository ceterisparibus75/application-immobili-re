/**
 * Sortie du locataire : repérage de la dernière période de facturation.
 *
 * Le montant de la dernière échéance n'est PAS calculé ici : la facture de
 * sortie appelle le moteur habituel (src/lib/lease-exit-invoice.ts, qui
 * s'appuie sur `computeProratedPeriodRent` et `buildRentCallLines`). Ce
 * module ne fournit que la période qui contient la date de sortie et la mise
 * au jour près des dates (A74 à A76, 17/12/2026 : l'ancien calcul parallèle
 * partait toujours du 1er jour de la période et ignorait révisions, avenants
 * et franchise).
 *
 * Toutes les dates sont traitées au jour près en UTC (les dates saisies
 * « AAAA-MM-JJ » sont stockées à minuit UTC). Fonctions pures, utilisables
 * côté client.
 */

export type ExitBillingFrequency = "MENSUEL" | "TRIMESTRIEL" | "SEMESTRIEL" | "ANNUEL";

const PERIOD_MONTHS: Record<ExitBillingFrequency, number> = {
  MENSUEL: 1,
  TRIMESTRIEL: 3,
  SEMESTRIEL: 6,
  ANNUEL: 12,
};

const DAY_MS = 86_400_000;

/** Date ramenée à minuit UTC du même jour calendaire. */
export function toUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** Nombre de jours de `start` à `end`, bornes incluses. */
export function daysInclusive(start: Date, end: Date): number {
  return Math.round((toUtcDay(end).getTime() - toUtcDay(start).getTime()) / DAY_MS) + 1;
}

/**
 * Période de facturation contenant `date` : mois, trimestre civil, semestre
 * civil ou année (civile, ou calée sur l'échéance annuelle contractuelle).
 */
export function getBillingPeriodContaining(
  date: Date,
  frequency: ExitBillingFrequency,
  annualAnchor?: { month: number; day: number } | null,
): { periodStart: Date; periodEnd: Date } {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();

  if (frequency === "ANNUEL" && annualAnchor) {
    // Cycle [anchor N-1, anchor N - 1 jour] (cf. computePeriodDates).
    let anchor = new Date(Date.UTC(y, annualAnchor.month - 1, annualAnchor.day));
    if (anchor.getTime() <= toUtcDay(date).getTime()) {
      anchor = new Date(Date.UTC(y + 1, annualAnchor.month - 1, annualAnchor.day));
    }
    const periodEnd = new Date(anchor.getTime() - DAY_MS);
    const periodStart = new Date(Date.UTC(anchor.getUTCFullYear() - 1, anchor.getUTCMonth(), anchor.getUTCDate()));
    return { periodStart, periodEnd };
  }

  const span = PERIOD_MONTHS[frequency] ?? 1;
  const firstMonth = Math.floor(m / span) * span;
  return {
    periodStart: new Date(Date.UTC(y, firstMonth, 1)),
    periodEnd: new Date(Date.UTC(y, firstMonth + span, 0)),
  };
}
