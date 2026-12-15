import type { AccountReviewStatus, EntryStatus, FixedAssetStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons des statuts de la comptabilité — source unique.
 * Écritures (`EntryStatus`) : avant le 15/12/2026, le code brut (« VALIDEE ») s'affichait.
 */
export const ENTRY_STATUS_LABELS: Record<EntryStatus, string> = {
  BROUILLON: "Brouillon",
  VALIDEE: "Validée",
  CLOTUREE: "Clôturée",
};

export const ENTRY_STATUS_TONES: Record<EntryStatus, StatusTone> = {
  BROUILLON: "neutral",
  VALIDEE: "success",
  CLOTUREE: "neutral",
};

/** Révision des comptes (dossier de travail de clôture). */
export const ACCOUNT_REVIEW_STATUS_LABELS: Record<AccountReviewStatus, string> = {
  TODO: "À justifier",
  IN_PROGRESS: "En cours",
  JUSTIFIED: "Justifié",
  REVIEWED: "Revu",
  ISSUE: "Anomalie",
};

export const ACCOUNT_REVIEW_STATUS_TONES: Record<AccountReviewStatus, StatusTone> = {
  TODO: "warning",
  IN_PROGRESS: "info",
  JUSTIFIED: "success",
  REVIEWED: "success",
  ISSUE: "danger",
};

/** Options du sélecteur de statut de révision, dans l'ordre du cycle. */
export const ACCOUNT_REVIEW_STATUS_OPTIONS = (Object.keys(ACCOUNT_REVIEW_STATUS_LABELS) as AccountReviewStatus[]).map(
  (value) => ({ value, label: ACCOUNT_REVIEW_STATUS_LABELS[value] }),
);

/** Immobilisations. */
export const FIXED_ASSET_STATUS_LABELS: Record<FixedAssetStatus, string> = {
  ACTIVE: "En cours",
  FULLY_DEPRECIATED: "Amortie",
  DISPOSED: "Sortie",
  ARCHIVED: "Archivée",
};

export const FIXED_ASSET_STATUS_TONES: Record<FixedAssetStatus, StatusTone> = {
  ACTIVE: "info",
  FULLY_DEPRECIATED: "neutral",
  DISPOSED: "neutral",
  ARCHIVED: "neutral",
};
