/** Baux d'habitation : aucune pénalité ni indemnité forfaitaire (art. 4 i loi n° 89-462). */
const RESIDENTIAL_LEASE_TYPES: ReadonlySet<string> = new Set([
  "HABITATION", "MEUBLE", "ETUDIANT", "MOBILITE", "COLOCATION", "SAISONNIER",
  "LOGEMENT_FONCTION", "ANAH", "CIVIL", "GLISSANT", "SOUS_LOCATION", "MIXTE",
]);

/**
 * Mentions de retard de paiement imprimées sur la facture et reprises dans le XML
 * Factur-X (notes AAB, PMD, PMT) : une seule rédaction pour les deux supports.
 * Taux par défaut = BCE + 10 points, sauf taux stipulé au bail, qui ne peut être
 * inférieur à 3 fois le taux d'intérêt légal ; indemnité de 40 € (D441-5 C. com.).
 * Aucun numéro d'article cité : L441-10 C. com. est abrogé au 01/01/2027 et la
 * loi impose d'indiquer le taux et le montant, pas la référence.
 */
export const MENTION_ESCOMPTE = "Pas d'escompte pour paiement anticipé.";
export const MENTION_PENALITES =
  "En cas de retard de paiement, pénalités exigibles dès le lendemain de la date d'échéance, sans rappel, au taux de refinancement de la Banque centrale européenne majoré de 10 points, sauf taux différent stipulé au bail (au moins trois fois le taux d'intérêt légal).";
export const MENTION_INDEMNITE =
  "Indemnité forfaitaire pour frais de recouvrement due par tout professionnel en retard de paiement : 40 €.";
export const LATE_PAYMENT_MENTION = `${MENTION_ESCOMPTE} ${MENTION_PENALITES} ${MENTION_INDEMNITE}`;

/**
 * Pénalités de retard et indemnité forfaitaire de 40 € :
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
