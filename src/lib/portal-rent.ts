import { monthlyEquivalent, monthsPerPeriod } from "@/lib/lease-periodicity";
import { rentInForce, type LeaseRentInForceInput } from "@/lib/rent-in-force";

/**
 * Loyer affiché au locataire sur son portail (A218, 17/12/2026).
 *
 * Règles communes de l'espace gestionnaire, jamais recalculées à côté :
 * - montant de l'échéance en vigueur à la date (`rentInForce`, révisions validées
 *   ET avenants : un avenant à effet futur n'apparaît pas avant sa date d'effet) ;
 * - `Lease.currentRentHT` est exprimé par échéance (`paymentFrequency`) : l'équivalent
 *   mensuel vient de `monthlyEquivalent`.
 *
 * Présentation retenue : le montant tel qu'il est facturé, avec sa périodicité
 * (« 3 000,00 € HT par trimestre »), puis, pour un bail non mensuel, l'équivalent
 * mensuel (« soit 1 000,00 € HT par mois »). Le locataire retrouve ainsi le montant
 * de ses appels de loyer sans confusion avec un loyer mensuel.
 */

const PERIOD_LABELS: Record<number, string> = {
  1: "mois",
  3: "trimestre",
  6: "semestre",
  12: "an",
};

export type PortalRentLease = LeaseRentInForceInput & { paymentFrequency?: string | null };

export type PortalRentSummary = {
  /** Loyer HT d'une échéance, en vigueur à la date. */
  rentPerPeriod: number;
  /** « mois », « trimestre », « semestre » ou « an ». */
  periodLabel: string;
  /** Équivalent mensuel HT. */
  monthlyRent: number;
  /** Bail facturé chaque mois (l'équivalent mensuel n'est pas répété). */
  isMonthly: boolean;
};

export function portalRentSummary(lease: PortalRentLease, date: Date = new Date()): PortalRentSummary {
  const rentPerPeriod = rentInForce(lease, date);
  const months = monthsPerPeriod(lease.paymentFrequency);
  return {
    rentPerPeriod,
    periodLabel: PERIOD_LABELS[months] ?? "mois",
    monthlyRent: Math.round(monthlyEquivalent(rentPerPeriod, lease.paymentFrequency) * 100) / 100,
    isMonthly: months === 1,
  };
}
