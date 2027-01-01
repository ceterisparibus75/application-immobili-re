import { sirenFrom } from "./vat-exemption";

/** Exclusions de la règle historique de présentation, sans qualification juridique du bail. */
const RESIDENTIAL_LEASE_TYPES: ReadonlySet<string> = new Set([
  "HABITATION", "MEUBLE", "ETUDIANT", "MOBILITE", "COLOCATION", "SAISONNIER",
  "LOGEMENT_FONCTION", "ANAH", "CIVIL", "GLISSANT", "SOUS_LOCATION", "MIXTE",
]);

/**
 * Mentions de retard de paiement imprimées sur la facture et reprises dans le XML
 * Factur-X (notes AAB, PMD, PMT) : une seule rédaction pour les deux supports.
 * Taux par défaut = BCE + 10 points, sauf taux stipulé au bail, qui ne peut être
 * inférieur à 3 fois le taux d'intérêt légal ; indemnité de 40 € (D441-5 C. com.).
 * Le II de L441-10 demeure dans la version du 1er janvier 2027.
 * Cette mention générique ne calcule aucun montant.
 */
export const MENTION_ESCOMPTE = "Pas d'escompte pour paiement anticipé.";
export const MENTION_PENALITES =
  "En cas de retard de paiement, pénalités exigibles dès le lendemain de la date d'échéance, sans rappel, au taux de refinancement de la Banque centrale européenne majoré de 10 points, sauf taux différent stipulé au bail (au moins trois fois le taux d'intérêt légal).";
export const MENTION_INDEMNITE =
  "Indemnité forfaitaire pour frais de recouvrement due par tout professionnel en retard de paiement : 40 €.";
export const LATE_PAYMENT_MENTION = `${MENTION_ESCOMPTE} ${MENTION_PENALITES} ${MENTION_INDEMNITE}`;

type PaymentContext = {
  invoiceType: string;
  isAvoir: boolean;
  reviewedPayment?: "professional" | "none" | "excluded";
  leaseType?: string | null;
  tenant?: { siren?: string | null };
  buyer?: { siren?: string | null; privateIndividual?: boolean } | null;
};

// Un numéro identifie la partie. Il ne prouve ni la nature de l'opération
// ni la clause applicable. Ne pas annoncer une pénalité en cas de doute.
export function paymentDisplay(data: PaymentContext) {
  if (data.invoiceType === "QUITTANCE" || data.invoiceType === "DEPOT_DE_GARANTIE") return "none";
  if (data.buyer?.privateIndividual) return "none";
  const id = sirenFrom(data.buyer === undefined ? data.tenant?.siren : data.buyer?.siren);
  if (!id) return "none";
  if (data.isAvoir || data.invoiceType === "AVOIR") return "excluded";
  if (data.reviewedPayment) return data.reviewedPayment;
  if (!data.leaseType) return "review";
  if (RESIDENTIAL_LEASE_TYPES.has(data.leaseType)) return "excluded";
  return ["COMMERCIAL_369", "BAIL_PROFESSIONNEL"].includes(data.leaseType) ? "professional" : "review";
}

export function shouldPrintLatePaymentPenalties(data: PaymentContext): boolean {
  return paymentDisplay(data) === "professional";
}

export function paymentNotes(data: PaymentContext) {
  const mode = paymentDisplay(data);
  if (mode === "none") return [];
  const suffix = mode === "review" ? "uniquement si le régime applicable à cette opération le prévoit." : "sans objet pour ce document.";
  return [
    { subjectCode: "AAB", content: MENTION_ESCOMPTE },
    { subjectCode: "PMD", content: mode === "professional" ? MENTION_PENALITES : "Pénalités de retard " + suffix },
    { subjectCode: "PMT", content: mode === "professional" ? MENTION_INDEMNITE : "Indemnité forfaitaire de recouvrement " + suffix },
  ];
}

export function paymentText(data: PaymentContext): string {
  return paymentNotes(data).map(note => note.content).join(" ");
}
