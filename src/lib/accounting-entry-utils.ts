export type JournalEntryAmountLine = {
  debit: string | number | null | undefined;
  credit: string | number | null | undefined;
};

export type JournalEntryTotals = {
  totalDebit: number;
  totalCredit: number;
  difference: number;
  isBalanced: boolean;
};

export type JournalEntryBalancePatch = {
  debit: string;
  credit: string;
};

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function parseAmount(value: string | number | null | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (!value) return 0;
  const parsed = Number.parseFloat(value.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatAmount(value: number): string {
  return roundCents(value).toFixed(2);
}

function toCents(value: number): number {
  return Math.round(value * 100);
}

/**
 * Totaux de saisie en centimes entiers, sans tolérance (audit A295) : même
 * règle que le serveur (`assertBalancedEntry`). Avant, un écart de 0,01 €
 * affichait « équilibrée » et le serveur refusait l'écriture.
 */
export function calculateJournalEntryTotals(lines: JournalEntryAmountLine[]): JournalEntryTotals {
  const debitCents = lines.reduce((sum, line) => sum + toCents(parseAmount(line.debit)), 0);
  const creditCents = lines.reduce((sum, line) => sum + toCents(parseAmount(line.credit)), 0);
  const differenceCents = Math.abs(debitCents - creditCents);

  return {
    totalDebit: debitCents / 100,
    totalCredit: creditCents / 100,
    difference: differenceCents / 100,
    isBalanced: differenceCents === 0 && debitCents > 0,
  };
}

export function getBalancingPatch(lines: JournalEntryAmountLine[]): JournalEntryBalancePatch | null {
  const totals = calculateJournalEntryTotals(lines);
  if (totals.isBalanced || totals.difference === 0) return null;

  if (totals.totalDebit > totals.totalCredit) {
    return { debit: "", credit: formatAmount(totals.totalDebit - totals.totalCredit) };
  }

  return { debit: formatAmount(totals.totalCredit - totals.totalDebit), credit: "" };
}
