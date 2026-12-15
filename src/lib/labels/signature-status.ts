import type { SignatureStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/** Libellés et tons des demandes de signature électronique (DocuSign) — source unique. */
export const SIGNATURE_STATUS_LABELS: Record<SignatureStatus, string> = {
  SENT: "Envoyée",
  DELIVERED: "Ouverte par le signataire",
  COMPLETED: "Signée",
  DECLINED: "Refusée",
  VOIDED: "Annulée",
};

export const SIGNATURE_STATUS_TONES: Record<SignatureStatus, StatusTone> = {
  SENT: "info",
  DELIVERED: "info",
  COMPLETED: "success",
  DECLINED: "danger",
  VOIDED: "neutral",
};
