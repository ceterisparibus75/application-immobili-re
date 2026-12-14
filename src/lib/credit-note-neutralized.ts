/**
 * Avoir neutralisé : avoir émis sur une facture passée ensuite en ANNULEE
 * (ancien flux « annuler la facture » qui créait l'avoir ET annulait la
 * facture). La facture annulée est exclue des soldes ; compter son avoir
 * créait un crédit fantôme au compte du locataire (anomalie B16, audit du
 * 14/12/2026). La paire facture annulée + avoir ne pèse rien.
 */
export function isNeutralizedCreditNote(invoice: {
  invoiceType: string;
  creditNoteFor?: { status: string } | null;
}): boolean {
  return invoice.invoiceType === "AVOIR" && invoice.creditNoteFor?.status === "ANNULEE";
}
