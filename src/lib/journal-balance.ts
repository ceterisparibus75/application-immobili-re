/**
 * Contrôle d'équilibre unique des écritures comptables (15/12/2026, audit A39-A43).
 *
 * Toute création de `JournalEntry` appelle `assertBalancedEntry(lignes)` juste
 * avant `journalEntry.create` : une écriture déséquilibrée ne doit jamais
 * atteindre la base (une facture fournisseur de 120 € TTC passait en
 * débit 100 / crédit 120 quand le compte de TVA manquait).
 *
 * Règles, comparées en centimes entiers (aucune tolérance au-delà de l'arrondi) :
 * - au moins deux lignes ;
 * - chaque débit et chaque crédit est un nombre fini, positif ou nul ;
 * - somme des débits = somme des crédits au centime ;
 * - au moins un montant non nul (une écriture vide n'a pas de sens).
 *
 * - chaque ligne porte un débit OU un crédit, jamais les deux ni aucun
 *   (classification commune `lineAmountProblem`, `entry-integrity.ts` : la
 *   même règle que la validation, la clôture et le FEC).
 *
 * Module pur : utilisable dans les actions, les routes et les fonctions de
 * `src/lib`.
 */
import { lineAmountProblem } from "@/lib/entry-integrity";

export type BalanceCheckLine = {
  debit?: number | null;
  credit?: number | null;
};

export class JournalBalanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JournalBalanceError";
  }
}

function toCents(value: number): number {
  return Math.round(value * 100);
}

function formatEuros(cents: number): string {
  return `${(cents / 100).toFixed(2).replace(".", ",")} €`;
}

function readAmount(value: number | null | undefined, side: "débit" | "crédit", index: number): number {
  if (value == null) return 0;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new JournalBalanceError(
      `Écriture refusée : le ${side} de la ligne ${index + 1} n'est pas un montant valide.`
    );
  }
  if (value < 0) {
    throw new JournalBalanceError(
      `Écriture refusée : le ${side} de la ligne ${index + 1} est négatif (${formatEuros(toCents(value))}).`
    );
  }
  return toCents(value);
}

/** Totaux en centimes, après contrôle des montants (sans contrôle d'équilibre). */
export function journalEntryTotalsInCents(lines: readonly BalanceCheckLine[]): {
  debitCents: number;
  creditCents: number;
} {
  let debitCents = 0;
  let creditCents = 0;
  lines.forEach((line, index) => {
    debitCents += readAmount(line.debit, "débit", index);
    creditCents += readAmount(line.credit, "crédit", index);
  });
  return { debitCents, creditCents };
}

/**
 * Lève `JournalBalanceError` (message en français) si l'écriture n'est pas
 * équilibrée. À appeler avant toute création d'écriture comptable.
 */
export function assertBalancedEntry(lines: readonly BalanceCheckLine[]): void {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new JournalBalanceError("Écriture refusée : une écriture comptable comporte au moins deux lignes.");
  }
  const { debitCents, creditCents } = journalEntryTotalsInCents(lines);
  if (debitCents === 0 && creditCents === 0) {
    throw new JournalBalanceError("Écriture refusée : tous les montants sont nuls.");
  }
  // Même classification des lignes que la validation, la clôture et le FEC
  // (entry-integrity, règle unique) : une ligne porte un débit OU un crédit.
  lines.forEach((line, index) => {
    const problem = lineAmountProblem(toCents(line.debit ?? 0), toCents(line.credit ?? 0));
    if (problem === "both") {
      throw new JournalBalanceError(`Écriture refusée : la ligne ${index + 1} porte à la fois un débit et un crédit.`);
    }
    if (problem === "empty") {
      throw new JournalBalanceError(`Écriture refusée : la ligne ${index + 1} n'a pas de montant.`);
    }
  });
  if (debitCents !== creditCents) {
    throw new JournalBalanceError(
      `Écriture refusée : elle n'est pas équilibrée (débit ${formatEuros(debitCents)}, crédit ${formatEuros(creditCents)}, écart ${formatEuros(Math.abs(debitCents - creditCents))}).`
    );
  }
}

/** Variante booléenne, pour un filtre ou un aperçu. */
export function isBalancedEntry(lines: readonly BalanceCheckLine[]): boolean {
  try {
    assertBalancedEntry(lines);
    return true;
  } catch (error) {
    if (error instanceof JournalBalanceError) return false;
    throw error;
  }
}

/**
 * Contrôle puis renvoie les lignes : s'écrit directement dans
 * `journalEntry.create({ data: { lines: { create: balancedLines(lignes) } } })`.
 */
export function balancedLines<T extends BalanceCheckLine>(lines: T[]): T[] {
  assertBalancedEntry(lines);
  return lines;
}
