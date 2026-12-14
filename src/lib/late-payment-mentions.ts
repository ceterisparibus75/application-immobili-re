/** Baux d'habitation : aucune pénalité ni indemnité forfaitaire (art. 4 i loi n° 89-462). */
const RESIDENTIAL_LEASE_TYPES: ReadonlySet<string> = new Set([
  "HABITATION", "MEUBLE", "ETUDIANT", "MOBILITE", "COLOCATION", "SAISONNIER",
  "LOGEMENT_FONCTION", "ANAH", "CIVIL", "GLISSANT", "SOUS_LOCATION", "MIXTE",
]);

/**
 * Pénalités de retard et indemnité forfaitaire de 40 € (L441-10 C. com.) :
 * uniquement entre professionnels — jamais sur une quittance ni un avoir, ni
 * pour un bail d'habitation (clause réputée non écrite, art. 4 i loi 1989).
 * Type de bail inconnu (facture hors bail) : mentions conservées.
 */
export function shouldPrintLatePaymentPenalties(data: {
  invoiceType: string;
  isAvoir: boolean;
  leaseType?: string | null;
}): boolean {
  if (data.isAvoir || data.invoiceType === "QUITTANCE" || data.invoiceType === "AVOIR") return false;
  return !(data.leaseType && RESIDENTIAL_LEASE_TYPES.has(data.leaseType));
}
