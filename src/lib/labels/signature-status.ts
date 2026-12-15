import type { SignatureStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/** Libellés et tons des demandes de signature électronique (DocuSign) — source unique. */
export const SIGNATURE_STATUS_LABELS: Record<SignatureStatus, string> = {
  CREATING: "Envoi en cours",
  FAILED: "Échec de l'envoi",
  SENT: "Envoyée",
  DELIVERED: "Ouverte par le signataire",
  COMPLETED: "Signée",
  DECLINED: "Refusée",
  VOIDED: "Annulée",
};

export const SIGNATURE_STATUS_TONES: Record<SignatureStatus, StatusTone> = {
  CREATING: "info",
  FAILED: "danger",
  SENT: "info",
  DELIVERED: "info",
  COMPLETED: "success",
  DECLINED: "danger",
  VOIDED: "neutral",
};
