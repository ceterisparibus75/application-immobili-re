/**
 * Reste dû d'une facture : montant attendu moins les paiements déjà imputés.
 * Pour une facture sous gestion de tiers, le montant attendu est le net
 * reversé par le mandataire (expectedNetAmount) quand il est renseigné.
 */
export function invoiceOutstanding(invoice: {
  totalTTC: number;
  isThirdPartyManaged?: boolean | null;
  expectedNetAmount?: number | null;
  payments?: { amount: number }[];
}): number {
  const target =
    invoice.isThirdPartyManaged && invoice.expectedNetAmount != null
      ? invoice.expectedNetAmount
      : invoice.totalTTC;
  const paid = (invoice.payments ?? []).reduce((sum, p) => sum + p.amount, 0);
  return Math.max(0, Math.round((target - paid) * 100) / 100);
}
