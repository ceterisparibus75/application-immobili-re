/**
 * Règle unique des pièces comptées dans le solde d'un locataire (décision du
 * 18/12/2026 « Le relevé suit la liste », relecture R24).
 *
 * Une pièce hors solde est ignorée ENTIÈREMENT : ni son montant, ni ses
 * règlements, ni ses rapprochements. Ses paiements manuels ne sont pas déduits,
 * les virements rapprochés de ses paiements ne sont pas comptés au crédit du
 * locataire, et ces rapprochements n'entrent dans la part d'aucun locataire
 * (décision du 18/12/2026 « Les ignorer », `tenant-bank-share.ts`).
 * Sont hors solde :
 *   - les factures annulées (ANNULEE) et en brouillon (BROUILLON) ;
 *   - les quittances (QUITTANCE) : un reçu ne facture rien, ses paiements
 *     doublent celui de la facture d'origine, même rapprochés d'un virement ;
 *   - l'avoir d'une facture annulée (paire neutre, anomalie B16).
 *
 * Utilisée par le solde de la liste (`computeTenantBalanceContext`), le
 * « Solde précédent » des PDF (`computeInvoicePreviousBalance`), le relevé du
 * compte (`getTenantAccountStatement`, donc la fiche et le relevé PDF), les
 * totaux de la fiche et la part des virements (`loadBankTransactionShareInputs`). Module pur, utilisable côté client.
 */

import { isNeutralizedCreditNote } from "@/lib/credit-note-neutralized";

export type BalanceInvoiceLike = {
  status?: string | null;
  invoiceType: string;
  creditNoteFor?: { status: string } | null;
};

/** Motif d'exclusion du solde, ou `null` si la pièce est comptée. */
export type BalanceExclusionReason = "ANNULEE" | "BROUILLON" | "QUITTANCE" | "AVOIR_NEUTRALISE";

export function balanceExclusionReason(invoice: BalanceInvoiceLike): BalanceExclusionReason | null {
  if (invoice.status === "ANNULEE") return "ANNULEE";
  if (invoice.status === "BROUILLON") return "BROUILLON";
  if (invoice.invoiceType === "QUITTANCE") return "QUITTANCE";
  if (isNeutralizedCreditNote(invoice)) return "AVOIR_NEUTRALISE";
  return null;
}

/** Vrai si la pièce (et ses règlements) entre dans le solde du locataire. */
export function isInvoiceInBalance(invoice: BalanceInvoiceLike): boolean {
  return balanceExclusionReason(invoice) === null;
}

/** Libellé du motif, pour l'encadré de la fiche. */
export const BALANCE_EXCLUSION_LABELS: Record<BalanceExclusionReason, string> = {
  ANNULEE: "facture annulée",
  BROUILLON: "facture en brouillon",
  QUITTANCE: "quittance",
  AVOIR_NEUTRALISE: "avoir d'une facture annulée",
};
