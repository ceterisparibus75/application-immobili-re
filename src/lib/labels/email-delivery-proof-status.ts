import type { EmailDeliveryProofStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons des preuves d'envoi des courriels (événements Resend) — source unique :
 * registre des preuves, fiche d'une preuve, carte de la facture, compteurs du registre.
 */
export const EMAIL_DELIVERY_PROOF_STATUS_LABELS: Record<EmailDeliveryProofStatus, string> = {
  SENDING: "En cours d'envoi",
  SENT: "Envoyé",
  DELIVERED: "Livré",
  BOUNCED: "Rejeté",
  COMPLAINED: "Plainte",
  DELIVERY_DELAYED: "Retardé",
  FAILED: "Échec",
};

export const EMAIL_DELIVERY_PROOF_STATUS_TONES: Record<EmailDeliveryProofStatus, StatusTone> = {
  SENDING: "neutral",
  SENT: "info",
  DELIVERED: "success",
  BOUNCED: "danger",
  COMPLAINED: "danger",
  DELIVERY_DELAYED: "warning",
  FAILED: "danger",
};
