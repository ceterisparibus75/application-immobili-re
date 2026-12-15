import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons des demandes RGPD (exercice des droits, `GdprRequest.status` en chaîne)
 * — source unique. Types de demande : `GDPR_REQUEST_TYPE_LABELS`.
 */
export const GDPR_REQUEST_STATUS_LABELS = {
  pending: "En attente",
  processing: "En cours",
  completed: "Traité",
  refused: "Refusé",
} as const satisfies Record<string, string>;

export type GdprRequestStatus = keyof typeof GDPR_REQUEST_STATUS_LABELS;

export const GDPR_REQUEST_STATUS_TONES: Record<GdprRequestStatus, StatusTone> = {
  pending: "warning",
  processing: "info",
  completed: "success",
  refused: "danger",
};

export const GDPR_REQUEST_TYPE_LABELS: Record<string, string> = {
  access: "Accès",
  rectification: "Rectification",
  deletion: "Suppression",
  portability: "Portabilité",
  opposition: "Opposition",
};
