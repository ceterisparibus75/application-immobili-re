/**
 * Facture de sortie du locataire (A74 à A77, 17/12/2026) : simple adaptation
 * du moteur habituel de facturation.
 *
 * La dernière période est calculée EXACTEMENT comme un appel de loyer
 * ordinaire (aperçu, génération, tâche quotidienne des brouillons) :
 * `computeProratedPeriodRent` puis `buildRentCallLines`, le bail portant la
 * date de sortie (`exitDate`). Le moteur habituel borne alors la période par
 * la date d'entrée (si elle tombe dans la période) et par la date de sortie,
 * applique la franchise, les paliers, le loyer progressif et ventile le loyer
 * avant / après une révision ou un avenant prenant effet dans la période.
 *
 * Seule la recherche de la période qui contient la date de sortie est propre
 * à la sortie (`getBillingPeriodContaining`, src/lib/lease-exit-prorata.ts).
 *
 * Module serveur (importe le moteur, qui charge Prisma) : l'aperçu du
 * formulaire passe par l'action `previewLeaseExit`.
 */

import {
  computeProratedPeriodRent,
  type ProratedPeriodRent,
  type ProratedPeriodRentInput,
} from "@/lib/rent-period";
import {
  buildRentCallLines,
  rentCallDisplayStart,
  type InvoicePreviewLine,
  type RentCallLease,
} from "@/actions/invoice-shared";
import { getBillingPeriodContaining, toUtcDay, type ExitBillingFrequency } from "@/lib/lease-exit-prorata";

export type ExitInvoiceLease = ProratedPeriodRentInput["lease"] &
  Omit<RentCallLease, "chargeProvisions"> & {
    paymentFrequency: ExitBillingFrequency;
    billingAnchorMonth?: number | null;
    billingAnchorDay?: number | null;
    chargeProvisions: Array<{
      label: string;
      monthlyAmount: number;
      vatRate: number;
      startDate?: Date | null;
      endDate?: Date | null;
    }>;
    lot?: { number: string; building: { name: string } } | null;
  };

export type ExitInvoice = {
  /** Début du cycle de facturation qui contient la sortie (base du prorata). */
  cyclePeriodStart: Date;
  /** Début de période enregistré sur la facture (comme la génération habituelle). */
  periodStart: Date;
  periodEnd: Date;
  prorated: ProratedPeriodRent;
  lines: InvoicePreviewLine[];
  rentHT: number;
  chargesHT: number;
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Lignes et totaux de la dernière période, jusqu'au jour de sortie inclus,
 * calculés par le moteur habituel.
 */
export async function computeExitInvoice(lease: ExitInvoiceLease, exitDate: Date): Promise<ExitInvoice> {
  const exit = toUtcDay(exitDate);
  const anchor =
    lease.billingAnchorMonth != null && lease.billingAnchorDay != null
      ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
      : null;
  const { periodStart: cyclePeriodStart, periodEnd } = getBillingPeriodContaining(exit, lease.paymentFrequency, anchor);

  // Provisions en vigueur au début de la période (même règle que
  // l'actualisation d'un brouillon, computeRentInvoiceDraft).
  const chargeProvisions = lease.chargeProvisions
    .filter(
      (cp) =>
        (!cp.startDate || cp.startDate.getTime() <= cyclePeriodStart.getTime()) &&
        (!cp.endDate || cp.endDate.getTime() >= cyclePeriodStart.getTime()),
    )
    .map(({ label, monthlyAmount, vatRate }) => ({ label, monthlyAmount, vatRate }));

  const leaseAtExit = { ...lease, exitDate: exit, chargeProvisions };
  const prorated = computeProratedPeriodRent({ periodStart: cyclePeriodStart, periodEnd, lease: leaseAtExit });
  const periodStart = rentCallDisplayStart(prorated, cyclePeriodStart, lease.paymentFrequency, !!anchor);

  const lotLabel = lease.lot ? `${lease.lot.building.name} – Lot ${lease.lot.number}` : "Lot non précisé";
  const periodLabel = periodStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const { rentHT, chargesHT, lines } = await buildRentCallLines({
    lease: leaseAtExit,
    prorated,
    periodStart: cyclePeriodStart,
    periodEnd,
    lotLabel,
    periodLabel,
    revisionsFromLease: true,
  });

  return {
    cyclePeriodStart,
    periodStart,
    periodEnd,
    prorated,
    lines,
    rentHT: round2(rentHT),
    chargesHT: round2(chargesHT),
    totalHT: round2(lines.reduce((s, l) => s + l.totalHT, 0)),
    totalVAT: round2(lines.reduce((s, l) => s + l.totalVAT, 0)),
    totalTTC: round2(lines.reduce((s, l) => s + l.totalTTC, 0)),
  };
}
