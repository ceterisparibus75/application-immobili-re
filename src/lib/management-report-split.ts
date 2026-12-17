// Comptes rendus d'agence : répartition d'une période entre titulaires
// (prorata automatique, une facture par segment).
//
// Une période qui couvre plusieurs titulaires du bail donne une part par
// segment de titularité (jours de Paris, `holdersForPeriod`), au prorata de
// ses jours. Un titulaire qui revient (A du 01 au 10, B du 11 au 20, A du 21
// au 31) a une part par segment : trois factures, chacune avec sa période
// exacte. Chaque montant du compte rendu (loyer brut, charges, honoraires HT
// et TTC, virement net) est réparti par `splitAmountBySegments` : arrondi au
// centime, le dernier segment absorbe l'écart, la somme des parts est
// exactement le montant du compte rendu.

import { holdersForPeriod, type HolderSegment, type LeaseHolderSource } from "@/lib/lease-state-at";

export type ReportAmounts = {
  grossRent: number;
  chargesAmount: number | null;
  feeAmountHT: number;
  feeAmountTTC: number;
  netTransfer: number;
};

export type ReportShare = ReportAmounts & {
  tenantId: string;
  /** Bornes de la part, à minuit UTC (convention des dates de période). */
  start: Date;
  end: Date;
  /** Jours de titularité dans la période, et jours de la période. */
  days: number;
  totalDays: number;
};

/** Jour calendaire (date locale de `holdersForPeriod`) → minuit UTC. */
function utcDay(d: Date): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

/**
 * Répartit un montant sur des segments (sans les fusionner par titulaire) au
 * prorata des jours : arrondi au centime, le dernier segment absorbe l'écart.
 */
export function splitAmountBySegments(amount: number, segments: HolderSegment[]): number[] {
  const totalDays = segments.reduce((s, seg) => s + seg.days, 0);
  if (totalDays === 0) return segments.map(() => 0);
  let allocated = 0;
  return segments.map((seg, i) => {
    const value = i === segments.length - 1
      ? Math.round((amount - allocated) * 100) / 100
      : Math.round(amount * (seg.days / totalDays) * 100) / 100;
    allocated = Math.round((allocated + value) * 100) / 100;
    return value;
  });
}

export function splitManagementReport(
  lease: LeaseHolderSource,
  periodStart: Date,
  periodEnd: Date,
  amounts: ReportAmounts,
): ReportShare[] {
  const holders = holdersForPeriod(lease, periodStart, periodEnd);
  const totalDays = holders.reduce((s, h) => s + h.days, 0);
  if (holders.length <= 1) {
    return [{
      ...amounts,
      tenantId: holders[0]?.tenantId ?? lease.tenantId,
      start: periodStart,
      end: periodEnd,
      days: totalDays,
      totalDays,
    }];
  }
  const gross = splitAmountBySegments(amounts.grossRent, holders);
  const charges = amounts.chargesAmount == null ? null : splitAmountBySegments(amounts.chargesAmount, holders);
  const feeHT = splitAmountBySegments(amounts.feeAmountHT, holders);
  const feeTTC = splitAmountBySegments(amounts.feeAmountTTC, holders);
  const net = splitAmountBySegments(amounts.netTransfer, holders);
  return holders.map((segment, i) => ({
    tenantId: segment.tenantId,
    start: utcDay(segment.start),
    end: utcDay(segment.end),
    days: segment.days,
    totalDays,
    grossRent: gross[i]!,
    chargesAmount: charges ? charges[i]! : null,
    feeAmountHT: feeHT[i]!,
    feeAmountTTC: feeTTC[i]!,
    netTransfer: net[i]!,
  }));
}
