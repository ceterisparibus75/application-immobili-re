// Comptes rendus d'agence : répartition d'une période entre titulaires
// (décision de l'utilisateur du 17/12/2026, « Prorata automatique »).
//
// Une période qui couvre plusieurs titulaires du bail donne une part par
// titulaire, au prorata de ses jours de titularité (jours de Paris,
// `holdersForPeriod`). Chaque montant du compte rendu (loyer brut, charges,
// honoraires HT et TTC, virement net) est réparti par `splitAmountByHolders` :
// arrondi au centime, la dernière part absorbe l'écart, la somme des parts
// est exactement le montant du compte rendu. Un titulaire qui revient
// (A → B → A) a une seule part (jours cumulés), qui court de son premier à son
// dernier jour dans la période.

import { holdersForPeriod, splitAmountByHolders, type LeaseHolderSource } from "@/lib/lease-state-at";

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
  const gross = splitAmountByHolders(amounts.grossRent, holders);
  const charges = amounts.chargesAmount == null ? null : splitAmountByHolders(amounts.chargesAmount, holders);
  const feeHT = splitAmountByHolders(amounts.feeAmountHT, holders);
  const feeTTC = splitAmountByHolders(amounts.feeAmountTTC, holders);
  const net = splitAmountByHolders(amounts.netTransfer, holders);
  return gross.map((part, i) => ({
    tenantId: part.tenantId,
    start: utcDay(part.start),
    end: utcDay(part.end),
    days: part.days,
    totalDays,
    grossRent: part.amount,
    chargesAmount: charges ? charges[i]!.amount : null,
    feeAmountHT: feeHT[i]!.amount,
    feeAmountTTC: feeTTC[i]!.amount,
    netTransfer: net[i]!.amount,
  }));
}
