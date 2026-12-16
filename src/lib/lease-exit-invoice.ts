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
  rentCallParts,
  type InvoicePreviewLine,
  type RentCallLease,
} from "@/actions/invoice-shared";
import type { LeaseHolderSource } from "@/lib/lease-state-at";
import { invoiceTotalsFromLines, roundCents } from "@/lib/invoice-rounding";
import { getBillingPeriodContaining, toUtcDay, type ExitBillingFrequency } from "@/lib/lease-exit-prorata";

export type ExitInvoiceLease = ProratedPeriodRentInput["lease"] &
  Omit<RentCallLease, "chargeProvisions"> &
  LeaseHolderSource & {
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

/**
 * Part de la dernière échéance due par un titulaire (A275, 18/12/2026) : un
 * changement de titulaire dans la période de sortie donne une facture par
 * titulaire, sur ses jours, comme la facturation ordinaire (`rentCallParts`).
 */
export type ExitInvoicePart = {
  tenantId: string;
  /** Période portée par la facture de ce titulaire. */
  periodStart: Date;
  periodEnd: Date;
  /** Plusieurs titulaires se partagent la période de sortie. */
  split: boolean;
  prorated: ProratedPeriodRent;
  lines: InvoicePreviewLine[];
  rentHT: number;
  chargesHT: number;
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
};

export type ExitInvoice = {
  /** Début du cycle de facturation qui contient la sortie (base du prorata). */
  cyclePeriodStart: Date;
  /** Début de période enregistré sur la facture (comme la génération habituelle). */
  periodStart: Date;
  periodEnd: Date;
  /** Prorata de la période entière (tous titulaires confondus), pour l'aperçu. */
  prorated: ProratedPeriodRent;
  /** Une part par titulaire de la période (une seule sans changement de titulaire). */
  parts: ExitInvoicePart[];
  /** Lignes de toutes les parts. */
  lines: InvoicePreviewLine[];
  rentHT: number;
  chargesHT: number;
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
};

/**
 * Lignes et totaux de la dernière période, jusqu'au jour de sortie inclus,
 * calculés par le moteur habituel, découpés par titulaire.
 */
export async function computeExitInvoice(lease: ExitInvoiceLease, exitDate: Date): Promise<ExitInvoice> {
  const exit = toUtcDay(exitDate);
  const anchor =
    lease.billingAnchorMonth != null && lease.billingAnchorDay != null
      ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
      : null;
  const { periodStart: cyclePeriodStart, periodEnd } = getBillingPeriodContaining(exit, lease.paymentFrequency, anchor);

  // Provisions : filtre unique des dates d'effet appliqué par
  // buildRentCallLines (provisionsForRange, lease-state-at.ts, A93), avec
  // prorata si une provision commence ou finit dans la période.
  const leaseAtExit = { ...lease, exitDate: exit };
  const prorated = computeProratedPeriodRent({ periodStart: cyclePeriodStart, periodEnd, lease: leaseAtExit });
  const periodStart = rentCallDisplayStart(prorated, cyclePeriodStart, lease.paymentFrequency, !!anchor);

  const lotLabel = lease.lot ? `${lease.lot.building.name} – Lot ${lease.lot.number}` : "Lot non précisé";
  const periodLabel = periodStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

  // Segments par titulaire du moteur ordinaire (A88, A275) : sans transfert
  // dans la période, une seule part portant la période nominale.
  const parts: ExitInvoicePart[] = [];
  for (const part of rentCallParts(leaseAtExit, cyclePeriodStart, periodEnd, !!anchor)) {
    const built = await buildRentCallLines({
      lease: leaseAtExit,
      prorated: part.prorated,
      periodStart: cyclePeriodStart,
      periodEnd,
      lotLabel,
      periodLabel,
      revisionsFromLease: true,
    });
    if (built.lines.length === 0) continue;
    parts.push({
      tenantId: part.tenantId,
      periodStart: part.split ? part.periodStart : periodStart,
      periodEnd: part.split ? part.periodEnd : periodEnd,
      split: part.split,
      prorated: part.prorated,
      lines: built.lines,
      rentHT: built.rentHT,
      chargesHT: built.chargesHT,
      ...invoiceTotalsFromLines(built.lines),
    });
  }

  const lines = parts.flatMap((part) => part.lines);
  return {
    cyclePeriodStart,
    periodStart,
    periodEnd,
    prorated,
    parts,
    lines,
    rentHT: roundCents(parts.reduce((s, p) => s + p.rentHT, 0)),
    chargesHT: roundCents(parts.reduce((s, p) => s + p.chargesHT, 0)),
    ...invoiceTotalsFromLines(lines),
  };
}
