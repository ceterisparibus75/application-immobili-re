/**
 * Règle unique d'arrondi au centime des factures, avoirs et quittances
 * (audit A287, 18/12/2026).
 *
 * Avant : le prorata de loyer était persisté brut (774,1935… € HT, TVA
 * 154,838 €, TTC 929,028 €) alors que le locataire paie 929,03 € ; cinq pièces
 * identiques totalisaient 4 645,14 € additionnées brutes contre 4 645,15 €
 * réglés.
 *
 * Règle, par ligne puis par pièce :
 * 1. HT de la ligne arrondi au centime ;
 * 2. TVA de la ligne = HT arrondi × taux, arrondie au centime ;
 * 3. TTC de la ligne = HT arrondi + TVA arrondie ;
 * 4. totaux de la pièce = somme des lignes arrondies (jamais un arrondi du
 *    total brut).
 * Arrondi « au plus proche, moitié loin de zéro », symétrique : l'avoir d'une
 * ligne vaut exactement l'opposé de la ligne (−929,03 € pour 929,03 €).
 * Prix unitaire : pour une quantité de 1, il est égal au HT arrondi ; sinon il
 * est conservé tel que saisi (un prix au kWh peut avoir plus de deux décimales).
 *
 * Module pur, sans dépendance serveur.
 */

/** Arrondi au centime, moitié loin de zéro, symétrique pour les montants négatifs. */
export function roundCents(value: number): number {
  if (!Number.isFinite(value)) return value;
  const sign = value < 0 ? -1 : 1;
  // Le léger décalage absorbe l'erreur binaire (1,005 × 100 = 100,49999…).
  const cents = Math.round(Math.abs(value) * 100 + 1e-6);
  return cents === 0 ? 0 : (sign * cents) / 100;
}

export type RoundableInvoiceLine = {
  quantity?: number | null;
  unitPrice?: number | null;
  vatRate: number;
  totalHT: number;
  totalVAT?: number | null;
  totalTTC?: number | null;
};

/** Ligne arrondie selon la règle unique (HT, TVA sur HT arrondi, TTC = HT + TVA). */
export function roundInvoiceLine<T extends RoundableInvoiceLine>(line: T): T & { totalHT: number; totalVAT: number; totalTTC: number } {
  const totalHT = roundCents(line.totalHT);
  const totalVAT = roundCents(totalHT * ((line.vatRate ?? 0) / 100));
  const totalTTC = roundCents(totalHT + totalVAT);
  const rounded = { ...line, totalHT, totalVAT, totalTTC };
  if (line.quantity === 1 && line.unitPrice != null) rounded.unitPrice = totalHT;
  return rounded;
}

export type InvoiceTotals = { totalHT: number; totalVAT: number; totalTTC: number };

/** Totaux d'une pièce = somme des lignes déjà arrondies (le résultat est ré-arrondi pour effacer le bruit binaire). */
export function invoiceTotalsFromLines(lines: readonly { totalHT: number; totalVAT: number; totalTTC?: number | null }[]): InvoiceTotals {
  let htCents = 0;
  let vatCents = 0;
  for (const line of lines) {
    htCents += Math.round(roundCents(line.totalHT) * 100);
    vatCents += Math.round(roundCents(line.totalVAT) * 100);
  }
  return { totalHT: htCents / 100, totalVAT: vatCents / 100, totalTTC: (htCents + vatCents) / 100 };
}

/** Lignes arrondies et totaux de la pièce, en une fois. */
export function roundInvoiceLines<T extends RoundableInvoiceLine>(
  lines: readonly T[],
): { lines: Array<T & InvoiceTotals>; totals: InvoiceTotals } {
  const rounded = lines.map((line) => roundInvoiceLine(line));
  return { lines: rounded, totals: invoiceTotalsFromLines(rounded) };
}

/** Vrai si le montant porte une fraction de centime (contrôle des pièces existantes). */
export function hasSubCentFraction(value: number): boolean {
  return Math.abs(value * 100 - Math.round(value * 100)) > 1e-6;
}
