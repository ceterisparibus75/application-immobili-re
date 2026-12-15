/**
 * Règle unique « périodicité du loyer » (17/12/2026).
 *
 * `Lease.currentRentHT` est exprimé PAR ÉCHÉANCE (`Lease.paymentFrequency`) :
 * un bail trimestriel de 3 000 € HT rapporte 12 000 € HT par an, jamais 36 000 €.
 * Les provisions sur charges (`ChargeProvision.monthlyAmount`) sont, elles,
 * toujours mensuelles.
 *
 * Référence : la facturation (`computePeriodDates` de `src/actions/invoice-shared.ts`
 * et le cron `generate-drafts`) — périodes calées sur le calendrier civil
 * (trimestres janvier-mars, avril-juin… ; semestres janvier-juin, juillet-décembre ;
 * année civile ou cycle ancré `billingAnchorMonth`/`billingAnchorDay`).
 *
 * Utilisée par la facturation (nombre de mois d'une échéance), la trésorerie
 * prévisionnelle (`cashflow-queries.ts`), la vérification des décomptes de
 * gestion déléguée (`src/lib/management-fees.ts`) et le suivi des indexations
 * (`periodsPerYear` de `indexation-tracking.ts`, qui y délègue).
 */

export const PAYMENT_FREQUENCY_MONTHS = {
  MENSUEL: 1,
  TRIMESTRIEL: 3,
  SEMESTRIEL: 6,
  ANNUEL: 12,
} as const;

export type LeasePaymentFrequency = keyof typeof PAYMENT_FREQUENCY_MONTHS;

/** Nombre de mois couverts par une échéance (périodicité inconnue ou absente : mensuelle). */
export function monthsPerPeriod(frequency: string | null | undefined): number {
  if (frequency && frequency in PAYMENT_FREQUENCY_MONTHS) {
    return PAYMENT_FREQUENCY_MONTHS[frequency as LeasePaymentFrequency];
  }
  return 1;
}

/** Nombre d'échéances par an. */
export function periodsPerYear(frequency: string | null | undefined): number {
  return 12 / monthsPerPeriod(frequency);
}

/** Montant annuel d'un montant exprimé par échéance. */
export function annualAmount(amountPerPeriod: number, frequency: string | null | undefined): number {
  return amountPerPeriod * periodsPerYear(frequency);
}

/** Équivalent mensuel d'un montant exprimé par échéance. */
export function monthlyEquivalent(amountPerPeriod: number, frequency: string | null | undefined): number {
  return amountPerPeriod / monthsPerPeriod(frequency);
}

/** Nombre d'échéances (éventuellement fractionnaire) contenues dans `months` mois. */
export function periodsInMonths(months: number, frequency: string | null | undefined): number {
  return months / monthsPerPeriod(frequency);
}

/** Montant dû sur `months` mois pour un montant exprimé par échéance. */
export function amountForMonths(
  amountPerPeriod: number,
  frequency: string | null | undefined,
  months: number,
): number {
  return amountPerPeriod * periodsInMonths(months, frequency);
}

/**
 * Le loyer d'un bail est-il exigible dans le mois civil `monthIndex` (0 = janvier) ?
 *
 * Mêmes échéances que la facturation : chaque mois en mensuel ; janvier, avril,
 * juillet et octobre en trimestriel ; janvier et juillet en semestriel ; mois
 * d'ancrage (`billingAnchorMonth`, 1-12) ou janvier en annuel. Le terme ne
 * change pas le mois : à échoir, l'échéance tombe au premier jour de la période ;
 * à terme échu, au lendemain de sa fin, c'est-à-dire au premier jour de la
 * période suivante (même mois civil d'une année sur l'autre).
 */
export function isRentDueInMonth(
  lease: { paymentFrequency?: string | null; billingAnchorMonth?: number | null },
  monthIndex: number,
): boolean {
  const months = monthsPerPeriod(lease.paymentFrequency);
  const month = ((monthIndex % 12) + 12) % 12;
  if (months === 12) {
    const anchor = lease.billingAnchorMonth;
    const anchorIndex = anchor && anchor >= 1 && anchor <= 12 ? anchor - 1 : 0;
    return month === anchorIndex;
  }
  return month % months === 0;
}
