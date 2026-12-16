import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons des demandes RGPD (exercice des droits, `GdprRequest.status` en chaîne)
 * — source unique. Types de demande : `GDPR_REQUEST_TYPE_LABELS`.
 */
export const GDPR_REQUEST_STATUS_LABELS = {
  pending: "En attente",
  processing: "En cours",
  /** Effacement fait en base, fichiers encore à supprimer du stockage (A252). */
  files_pending: "Anonymisé — fichiers en suppression",
  completed: "Traité",
  refused: "Refusé",
} as const satisfies Record<string, string>;

export type GdprRequestStatus = keyof typeof GDPR_REQUEST_STATUS_LABELS;

export const GDPR_REQUEST_STATUS_TONES: Record<GdprRequestStatus, StatusTone> = {
  pending: "warning",
  processing: "info",
  files_pending: "warning",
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
