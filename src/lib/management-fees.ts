/**
 * Règle unique « honoraires de gestion déléguée » (17/12/2026).
 *
 * Référence : la facturation. Chaque appel de loyer d'un bail sous gestion de
 * tiers porte des honoraires calculés par `computeManagementFee` sur les
 * montants de l'appel (`invoice-shared.ts` › `computeInvoicePreview`,
 * `invoice-generation.ts`) :
 * - FORFAIT : `managementFeeValue` HT par appel de loyer (donc par échéance) ;
 * - POURCENTAGE : `managementFeeValue` % de la base `managementFeeBasis` —
 *   `LOYER_HT` (loyer HT), `LOYER_CHARGES_HT` (loyer HT + provisions HT) ou, par
 *   défaut (`TOTAL_TTC`), le total TTC de l'appel, où chaque provision porte SON
 *   taux de TVA (`ChargeProvision.vatRate`) — jamais celui des honoraires ;
 * - TVA des honoraires : `managementFeeVatRate` (20 % par défaut) appliquée aux
 *   seuls honoraires HT, arrondie au centime.
 *
 * `computeExpectedManagementAmounts` reconstitue un appel de loyer à partir du
 * bail (loyer par échéance, provisions mensuelles × mois de l'échéance, voir
 * `src/lib/lease-periodicity.ts`), y applique `computeManagementFee`, puis
 * multiplie par le nombre d'échéances de la période contrôlée. La vérification
 * des décomptes de gestion déléguée (`third-party-statement-shared.ts`) n'a pas
 * d'autre moteur.
 */

import { monthsPerPeriod, periodsInMonths } from "@/lib/lease-periodicity";

export type ManagementFeeLease = {
  managementFeeType: string | null;
  managementFeeValue: number | null;
  managementFeeBasis: string | null;
  managementFeeVatRate: number | null;
};

export type ManagementFee = { feeHT: number; feeVAT: number; feeTTC: number };

/** Taux de TVA des honoraires quand le bail n'en précise pas. */
export const DEFAULT_MANAGEMENT_FEE_VAT_RATE = 20;
/** Taux de TVA du loyer quand le bail est soumis à TVA sans taux précisé (même repli que la facturation). */
export const DEFAULT_RENT_VAT_RATE = 20;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Le bail porte-t-il des honoraires de gestion ? */
export function hasManagementFee(lease: ManagementFeeLease): boolean {
  return Boolean(lease.managementFeeType && lease.managementFeeValue);
}

/** Honoraires de gestion d'un appel de loyer (montants de l'appel). */
export function computeManagementFee(
  lease: ManagementFeeLease,
  rentHT: number,
  chargesHT: number,
  totalTTC: number,
): ManagementFee {
  if (!hasManagementFee(lease)) {
    return { feeHT: 0, feeVAT: 0, feeTTC: 0 };
  }

  let feeHT: number;
  if (lease.managementFeeType === "FORFAIT") {
    feeHT = lease.managementFeeValue as number;
  } else {
    const base =
      lease.managementFeeBasis === "LOYER_HT"
        ? rentHT
        : lease.managementFeeBasis === "LOYER_CHARGES_HT"
          ? rentHT + chargesHT
          : totalTTC;
    feeHT = round2(base * ((lease.managementFeeValue as number) / 100));
  }

  const vatRate = lease.managementFeeVatRate ?? DEFAULT_MANAGEMENT_FEE_VAT_RATE;
  const feeVAT = round2(feeHT * (vatRate / 100));
  return { feeHT, feeVAT, feeTTC: round2(feeHT + feeVAT) };
}

export type ExpectedAmountsLease = ManagementFeeLease & {
  paymentFrequency?: string | null;
  currentRentHT: number;
  vatApplicable: boolean;
  vatRate: number | null;
  chargeProvisions: Array<{ monthlyAmount: number; vatRate: number }>;
};

export type ExpectedManagementAmounts = {
  /** Loyer TTC attendu sur la période. */
  expectedRent: number;
  /** Provisions sur charges TTC (chacune à son taux) attendues sur la période. */
  expectedProvisions: number;
  /** Honoraires TTC attendus sur la période, `null` si le bail n'en porte pas. */
  expectedFees: number | null;
  /** Nombre d'échéances de loyer contenues dans la période. */
  periods: number;
};

/**
 * Montants attendus d'un bail sous gestion de tiers sur une période de
 * `months` mois : appel de loyer reconstitué comme à la facturation, multiplié
 * par le nombre d'échéances de la période.
 */
export function computeExpectedManagementAmounts(
  lease: ExpectedAmountsLease,
  months: number,
): ExpectedManagementAmounts {
  const periodMonths = monthsPerPeriod(lease.paymentFrequency);
  const periods = periodsInMonths(months, lease.paymentFrequency);

  const rentHT = lease.currentRentHT;
  const rentVatRate = lease.vatApplicable ? (lease.vatRate ?? DEFAULT_RENT_VAT_RATE) : 0;
  const rentTTC = rentHT * (1 + rentVatRate / 100);

  let chargesHT = 0;
  let chargesTTC = 0;
  for (const provision of lease.chargeProvisions) {
    const ht = provision.monthlyAmount * periodMonths;
    chargesHT += ht;
    chargesTTC += ht * (1 + provision.vatRate / 100);
  }

  const fee = computeManagementFee(lease, rentHT, chargesHT, rentTTC + chargesTTC);

  return {
    expectedRent: round2(rentTTC * periods),
    expectedProvisions: round2(chargesTTC * periods),
    expectedFees: hasManagementFee(lease) ? round2(fee.feeTTC * periods) : null,
    periods,
  };
}
