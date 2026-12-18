/**
 * Montants comptables en centimes entiers (audit Codex du 17/12/2026, A106).
 *
 * Un montant en euros (Float en base) est converti en centimes par `toCents`,
 * qui applique la règle A287 (`roundCents`, `src/lib/invoice-rounding.ts`) :
 * moitié loin de zéro, symétrique pour les négatifs (10,125 € → 10,13 € ;
 * −10,125 € → −10,13 €). Les comparaisons se font ensuite sur des entiers,
 * SANS tolérance : 10,00 € au débit et 10,01 € au crédit sont déséquilibrés,
 * un solde de 0,01 € n'est pas nul. Les anciennes comparaisons
 * `Math.abs(a - b) <= 0.01` acceptaient un écart d'un centime.
 *
 * Deux règles d'arrondi coexistent : plusieurs modules gardent leur propre
 * `toCents` en `Math.round(x * 100)` (demi-centime positif vers le haut,
 * négatif vers zéro) — lettrage (`lettering-balance`), emprunts (`loan-shared`),
 * factures fournisseurs (`supplier-invoice-accounting`), empreintes de revue de
 * comptes (`account-review-fingerprint`), entre autres. Elles ne diffèrent que
 * sur un demi-centime exact (montant à trois décimales).
 *
 * Module pur. Un contrôle d'équilibre commun (`assertBalancedEntry`,
 * `src/lib/journal-balance.ts`) est préparé sur un autre chantier : les deux
 * seront unifiés à la fusion.
 */

import { roundCents } from "@/lib/invoice-rounding";

/**
 * Montant en euros → centimes entiers : arrondi au plus proche, moitié loin de
 * zéro, symétrique pour les montants négatifs — règle A287 (`roundCents`) :
 * 10,125 € → 1 013 centimes, −10,125 € → −1 013 centimes (relecture R21 :
 * `Math.round` arrondissait −1 012,5 à −1 012).
 */
export function toCents(amount: number): number {
  const cents = Math.round(roundCents(amount) * 100);
  return cents === 0 ? 0 : cents;
}

/** Centimes entiers → euros. */
export function fromCents(cents: number): number {
  return cents / 100;
}

/** Somme exacte de montants en euros, calculée en centimes. */
export function sumCents(amounts: Iterable<number>): number {
  let total = 0;
  for (const amount of amounts) total += toCents(amount);
  return total;
}

/** Vrai si le montant vaut zéro au centime près (0,01 € n'est pas nul). */
export function isZeroAmount(amount: number): boolean {
  return toCents(amount) === 0;
}

/** Vrai si les deux montants sont égaux au centime (aucune tolérance). */
export function sameAmount(a: number, b: number): boolean {
  return toCents(a) === toCents(b);
}

/**
 * Vrai si les lignes sont équilibrées : total des débits = total des crédits,
 * au centime exact.
 */
export function linesBalanceInCents(lines: ReadonlyArray<{ debit: number; credit: number }>): boolean {
  return sumCents(lines.map((line) => line.debit)) === sumCents(lines.map((line) => line.credit));
}

/**
 * Solde : somme de montants signés, chaque montant arrondi au centime AVANT
 * l'addition (règle unique des soldes, décision du 17/12/2026 « Centimes
 * partout ») : compte locataire (`computeTenantBalances`), relevé du compte
 * (`getTenantAccountStatement`), « Solde précédent » des PDF
 * (`computeInvoicePreviousBalance`), reste dû d'une facture
 * (`invoiceOutstanding`). Le résultat est déjà au centime et ne dépend pas de
 * l'ordre des additions. Un montant historique à plus de deux décimales
 * (929,028 €) compte pour son arrondi (929,03 €).
 */
export function signedBalance(amounts: Iterable<number>): number {
  return fromCents(sumCents(amounts));
}
