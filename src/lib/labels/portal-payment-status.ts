import type { InvoiceStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons des appels de loyer et quittances vus par le locataire (portail :
 * historique des paiements, onglet Documents) — source unique. Vocabulaire du locataire :
 * une facture envoyée ou validée « attend » son paiement (ton `warning` : action attendue).
 * Avant le 15/12/2026, un statut absent de la table s'affichait « En attente » (historique)
 * ou « En retard » (Documents), y compris pour une facture annulée ou partiellement payée.
 */
export const PORTAL_PAYMENT_STATUS_LABELS: Record<InvoiceStatus, string> = {
  BROUILLON: "Brouillon",
  VALIDEE: "Validée",
  ENVOYEE: "En attente",
  EN_ATTENTE: "En attente",
  PAYE: "Payé",
  PARTIELLEMENT_PAYE: "Partiellement payé",
  EN_RETARD: "En retard",
  RELANCEE: "En retard",
  LITIGIEUX: "En litige",
  IRRECOUVRABLE: "Irrécouvrable",
  ANNULEE: "Annulée",
};

export const PORTAL_PAYMENT_STATUS_TONES: Record<InvoiceStatus, StatusTone> = {
  BROUILLON: "neutral",
  VALIDEE: "warning",
  ENVOYEE: "warning",
  EN_ATTENTE: "warning",
  PAYE: "success",
  PARTIELLEMENT_PAYE: "warning",
  EN_RETARD: "danger",
  RELANCEE: "danger",
  LITIGIEUX: "danger",
  IRRECOUVRABLE: "neutral",
  ANNULEE: "neutral",
};
