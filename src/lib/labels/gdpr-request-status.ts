import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons des demandes RGPD (exercice des droits, `GdprRequest.status` en chaîne)
 * — source unique. Types de demande : `GDPR_REQUEST_TYPE_LABELS`.
 */
export const GDPR_REQUEST_STATUS_LABELS = {
  pending: "En attente",
  processing: "En cours",
  /** Traitement interrompu après le début de l'effacement : reprise seule, refus impossible (contre-audit A253). */
  interrupted: "Interrompue — à reprendre",
  /** Effacement fait en base, fichiers encore à supprimer du stockage (A252). */
  files_pending: "Anonymisé — fichiers en suppression",
  completed: "Traité",
  refused: "Refusé",
} as const satisfies Record<string, string>;

/** Statut d'une demande dont le traitement a échoué après une opération irréversible. */
export const GDPR_INTERRUPTED_STATUS = "interrupted";

export const GDPR_STALE_MS = 15 * 60 * 1000;

export type GdprRequestStatus = keyof typeof GDPR_REQUEST_STATUS_LABELS;

export const GDPR_REQUEST_STATUS_TONES: Record<GdprRequestStatus, StatusTone> = {
  pending: "warning",
  processing: "info",
  interrupted: "danger",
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
