/**
 * Règle unique de l'« écho » d'un virement (décision du 18/12/2026 « Règle de
 * la liste », relecture R21).
 *
 * Un paiement manuel de mode « virement » qui porte la même référence qu'un
 * virement déjà compté pour ce locataire est un écho de ce virement (ancien
 * paiement saisi à la main pour le même argent) : il n'est pas compté dans le
 * solde. Un virement est « compté » dès qu'il est rapproché d'une facture du
 * locataire ou d'une de ses reprises rapprochées, quels que soient son sens
 * (montant négatif compris) et la part qui revient au locataire (part nulle
 * comprise).
 *
 * Utilisée par le solde de la liste et de la fiche (`tenantBalanceFromComponents`),
 * le relevé du compte (`getTenantAccountStatement`), le « Solde précédent » des
 * PDF (`computeInvoicePreviousBalance`) et le calcul d'effet du nettoyage des
 * trop-perçus. Module pur.
 */

/** Vrai si le mode de paiement est un virement. */
export function isVirementMethod(method: string | null | undefined): boolean {
  return Boolean(method?.toLowerCase().includes("virement"));
}

/** Références nettoyées des virements comptés pour le locataire. */
export function echoReferences(references: Iterable<string | null | undefined>): Set<string> {
  const refs = new Set<string>();
  for (const reference of references) {
    const trimmed = reference?.trim();
    if (trimmed) refs.add(trimmed);
  }
  return refs;
}

/** Vrai si le paiement manuel est l'écho d'un virement compté (il n'entre pas dans le solde). */
export function isEchoPayment(
  payment: { reference: string | null | undefined; virement: boolean },
  refs: ReadonlySet<string>,
): boolean {
  const reference = payment.reference?.trim();
  return Boolean(reference && payment.virement && refs.has(reference));
}
