// Capital restant dû (CRD) d'un emprunt à une date — source unique (audit A55, 17/12/2026).
//
// Règle : l'échéance « en vigueur » à une date est la dernière échéance du
// tableau d'amortissement dont la date d'échéance est passée ou tombe ce jour-là
// (dueDate ≤ date). Le CRD est son `remainingBalance` ; sans échéance passée,
// c'est le capital emprunté. La mensualité courante est celle de cette échéance
// (à défaut de toute échéance passée, celle de la première échéance à venir) ;
// elle vaut 0 une fois l'emprunt soldé.
//
// Utilisée par la liste des emprunts (`/emprunts`), la frise « Durée résiduelle »
// du profil de dette et le collecteur de l'évaluation IA. La courbe d'extinction
// garde volontairement la convention « fin de mois » (encours après les
// échéances du mois), affichée comme telle dans l'interface.

export type AmortizationLineForOutstanding = {
  period: number;
  dueDate: Date | string;
  remainingBalance: number;
  totalPayment?: number | null;
};

export type LoanOutstanding<L extends AmortizationLineForOutstanding = AmortizationLineForOutstanding> = {
  /** Capital restant dû à la date. */
  remainingBalance: number;
  /** Échéance courante (mensualité, trimestrialité…) ; 0 si l'emprunt est soldé. */
  currentPayment: number | null;
  /** Échéance en vigueur (dernière échéance passée), ou null s'il n'y en a pas. */
  currentLine: L | null;
};

/** Dernière échéance dont la date est passée ou égale à `date` (ordre des périodes). */
export function amortizationLineInForce<L extends AmortizationLineForOutstanding>(
  lines: readonly L[],
  date: Date = new Date(),
): L | null {
  const limit = date.getTime();
  let best: L | null = null;
  for (const line of lines) {
    if (new Date(line.dueDate).getTime() > limit) continue;
    if (best === null || line.period > best.period) best = line;
  }
  return best;
}

/**
 * CRD à partir de l'échéance en vigueur déjà sélectionnée (par exemple par une
 * requête `dueDate ≤ aujourd'hui`, tri par période décroissante, `take: 1`).
 */
export function outstandingFromLineInForce(
  loanAmount: number,
  lineInForce: { remainingBalance: number } | null | undefined,
): number {
  return lineInForce ? lineInForce.remainingBalance : loanAmount;
}

/** Capital restant dû et échéance courante d'un emprunt à `date` (aujourd'hui par défaut). */
export function loanOutstandingAt<L extends AmortizationLineForOutstanding>(
  loan: { amount: number; amortizationLines: readonly L[] },
  date: Date = new Date(),
): LoanOutstanding<L> {
  const currentLine = amortizationLineInForce(loan.amortizationLines, date);
  const remainingBalance = outstandingFromLineInForce(loan.amount, currentLine);

  let currentPayment: number | null;
  if (remainingBalance <= 0 && currentLine) {
    currentPayment = 0;
  } else if (currentLine) {
    currentPayment = currentLine.totalPayment ?? null;
  } else {
    const upcoming = [...loan.amortizationLines].sort((a, b) => a.period - b.period)[0];
    currentPayment = upcoming?.totalPayment ?? null;
  }

  return { remainingBalance, currentPayment, currentLine };
}
