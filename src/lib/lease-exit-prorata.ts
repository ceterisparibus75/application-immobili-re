/**
 * Prorata de la dernière échéance à la sortie du locataire (B7).
 *
 * Le loyer et les provisions sont dus jusqu'au jour de la sortie effective
 * (restitution des clés) inclus : la période de facturation qui contient la
 * date de sortie est facturée au prorata des jours occupés.
 *
 * Toutes les dates sont traitées au jour près en UTC (les dates saisies
 * « AAAA-MM-JJ » sont stockées à minuit UTC). Fonctions pures.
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

export type ProrataResult = {
  occupiedDays: number;
  totalDays: number;
  /** Montant proratisé, arrondi au centime. */
  amount: number;
};

/** Prorata d'un montant de période, du début de période au jour de sortie inclus. */
export function prorateUntilExit(params: {
  periodStart: Date;
  periodEnd: Date;
  exitDate: Date;
  periodAmount: number;
}): ProrataResult {
  const totalDays = daysInclusive(params.periodStart, params.periodEnd);
  const exit = toUtcDay(params.exitDate);
  let occupiedDays: number;
  if (exit.getTime() < toUtcDay(params.periodStart).getTime()) occupiedDays = 0;
  else if (exit.getTime() >= toUtcDay(params.periodEnd).getTime()) occupiedDays = totalDays;
  else occupiedDays = daysInclusive(params.periodStart, exit);
  const amount = Math.round(((params.periodAmount * occupiedDays) / totalDays) * 100) / 100;
  return { occupiedDays, totalDays, amount };
}

export type ExitInvoiceLine = {
  label: string;
  quantity: number;
  unitPrice: number;
  vatRate: number;
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Lignes de la facture de sortie : loyer de la période et provisions sur
 * charges (montants mensuels × mois de la période), au prorata des jours.
 */
export function buildExitInvoiceLines(params: {
  exitDate: Date;
  frequency: ExitBillingFrequency;
  annualAnchor?: { month: number; day: number } | null;
  periodRentHT: number;
  rentVatRate: number;
  monthlyCharges: Array<{ label: string; monthlyAmount: number; vatRate: number }>;
  lotLabel: string;
}): {
  periodStart: Date;
  periodEnd: Date;
  occupiedDays: number;
  totalDays: number;
  lines: ExitInvoiceLine[];
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
} {
  const { periodStart, periodEnd } = getBillingPeriodContaining(params.exitDate, params.frequency, params.annualAnchor);
  const months = PERIOD_MONTHS[params.frequency] ?? 1;
  const exitLabel = toUtcDay(params.exitDate).toLocaleDateString("fr-FR", { timeZone: "UTC" });
  const startLabel = periodStart.toLocaleDateString("fr-FR", { timeZone: "UTC" });

  const makeLine = (label: string, periodAmount: number, vatRate: number): ExitInvoiceLine & ProrataResult => {
    const prorata = prorateUntilExit({ periodStart, periodEnd, exitDate: params.exitDate, periodAmount });
    const totalHT = prorata.amount;
    const totalVAT = round2(totalHT * (vatRate / 100));
    return {
      ...prorata,
      label: `${label} du ${startLabel} au ${exitLabel} (prorata ${prorata.occupiedDays}/${prorata.totalDays} j.)`,
      quantity: 1,
      unitPrice: totalHT,
      vatRate,
      totalHT,
      totalVAT,
      totalTTC: round2(totalHT + totalVAT),
    };
  };

  const rentLine = makeLine(`Loyer ${params.lotLabel}`, params.periodRentHT, params.rentVatRate);
  const chargeLines = params.monthlyCharges
    .filter((charge) => charge.monthlyAmount > 0)
    .map((charge) => makeLine(charge.label, charge.monthlyAmount * months, charge.vatRate));

  const lines: ExitInvoiceLine[] = [rentLine, ...chargeLines]
    .filter((line) => line.totalHT > 0)
    .map(({ label, quantity, unitPrice, vatRate, totalHT, totalVAT, totalTTC }) => ({
      label, quantity, unitPrice, vatRate, totalHT, totalVAT, totalTTC,
    }));

  return {
    periodStart,
    periodEnd,
    occupiedDays: rentLine.occupiedDays,
    totalDays: rentLine.totalDays,
    lines,
    totalHT: round2(lines.reduce((sum, line) => sum + line.totalHT, 0)),
    totalVAT: round2(lines.reduce((sum, line) => sum + line.totalVAT, 0)),
    totalTTC: round2(lines.reduce((sum, line) => sum + line.totalTTC, 0)),
  };
}
