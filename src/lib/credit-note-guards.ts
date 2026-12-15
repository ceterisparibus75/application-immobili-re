import { formatEuro } from "@/lib/invoice-pdf-format";
import { invoiceOutstanding, type OutstandingCreditNote } from "@/lib/invoice-outstanding";

/**
 * Garde-fous des avoirs (15/12/2026). Fonctions pures, testées.
 *
 * 1. Signe : un avoir porte toujours un montant TTC strictement négatif. Un avoir
 *    positif (ex. MTGFINVAV-2026-0001, +13,04 €, saisi comme facture ponctuelle de
 *    type « Avoir » avec des prix positifs) augmentait la dette du locataire au lieu
 *    de la réduire. Refusé à la création et à la validation.
 * 2. Surplus : un avoir qui dépasse le reste dû de sa facture d'origine n'est validé
 *    qu'après confirmation explicite. Le lettrage (`lettrerAvoirSurOrigine`) ne solde
 *    alors que le reste dû ; le surplus reste un crédit du locataire, à rembourser ou
 *    à imputer. Même base que le lettrage : TTC − paiements (− autres avoirs émis).
 */

export function creditNoteSignError(totalTTC: number): string | null {
  if (totalTTC < -0.005) return null;
  return `Un avoir doit avoir un montant négatif (montant actuel : ${formatEuro(totalTTC)}). Saisissez les prix unitaires des lignes en négatif, par exemple -50 pour un avoir de 50 €.`;
}

export type CreditNoteOrigin = {
  invoiceNumber?: string | null;
  status: string;
  totalTTC: number;
  payments?: Array<{ amount: number | null }> | null;
  /** Autres avoirs émis sur la même facture (sans l'avoir examiné). */
  creditNotes?: OutstandingCreditNote[] | null;
};

export type CreditNoteSurplus = {
  /** Reste dû de la facture d'origine avant l'avoir. */
  resteDu: number;
  /** Montant de l'avoir (positif). */
  credit: number;
  /** Part de l'avoir qui ne sera pas imputée sur la facture d'origine (crédit du locataire). */
  surplus: number;
};

/** Statuts d'origine sur lesquels le lettrage n'impute rien (cf. lettrerAvoirSurOrigine). */
const ORIGIN_NOT_LETTRABLE = new Set(["PAYE", "ANNULEE", "BROUILLON", "IRRECOUVRABLE"]);

export function computeCreditNoteSurplus(creditNoteTotalTTC: number, origin: CreditNoteOrigin): CreditNoteSurplus {
  const credit = Math.max(0, Math.round(-creditNoteTotalTTC * 100) / 100);
  const resteDu = ORIGIN_NOT_LETTRABLE.has(origin.status) ? 0 : invoiceOutstanding(origin, { basis: "locataire" });
  const surplus = Math.max(0, Math.round((credit - resteDu) * 100) / 100);
  return { resteDu, credit, surplus };
}

/** Surplus au-delà d'un centime : confirmation explicite requise. */
export function hasCreditNoteSurplus(s: CreditNoteSurplus): boolean {
  return s.surplus > 0.01;
}

export function creditNoteSurplusMessage(s: CreditNoteSurplus, originNumber?: string | null): string {
  const facture = originNumber ? `la facture ${originNumber}` : "la facture d'origine";
  if (s.resteDu <= 0.01) {
    return `${facture.charAt(0).toUpperCase()}${facture.slice(1)} est déjà soldée : l'avoir de ${formatEuro(s.credit)} restera en entier un crédit du locataire, à rembourser ou à imputer.`;
  }
  return `L'avoir (${formatEuro(s.credit)}) dépasse le reste dû de ${facture} (${formatEuro(s.resteDu)}) : ${formatEuro(s.resteDu)} seront imputés sur la facture et ${formatEuro(s.surplus)} resteront un crédit du locataire, à rembourser ou à imputer.`;
}
