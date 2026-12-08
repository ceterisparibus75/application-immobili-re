/**
 * Statut d'indexation affiché dans la liste des baux (I15) — module PUR,
 * dérivé de computeRevisionProposal (aucun calcul de calendrier ici) :
 *   À préparer · En attente de validation · Attente INSEE · Bloqué : motif · À jour
 */

import type { RevisionBlockCode, RevisionProposal } from "@/lib/rent-revision-proposal";

export type LeaseIndexationVariant = "done" | "pending" | "soon" | "waiting" | "missing" | "none";

export type LeaseIndexationListKey =
  | "NOT_INDEXED"
  | "INACTIVE"
  | "TO_PREPARE"
  | "AWAITING_VALIDATION"
  | "WAITING_INSEE"
  | "BLOCKED"
  | "UP_TO_DATE";

export interface LeaseIndexationListStatus {
  key: LeaseIndexationListKey;
  label: string;
  detail: string | null;
  /** Motif complet (infobulle) */
  title: string | null;
  variant: LeaseIndexationVariant;
}

/** Motifs de blocage courts pour la liste. */
export const SHORT_BLOCK_REASONS: Partial<Record<RevisionBlockCode, string>> = {
  RENT_CHANGED: "loyer modifié",
  FIXED_RATE_MISSING: "taux manquant",
  BASE_QUARTER_MISSING: "trimestre de référence",
  BASE_INDEX_MISSING: "indice de base",
  DPE_FREEZE: "DPE F/G",
  INDEX_HISTORY_MISSING: "historique INSEE",
  VARIATION_TOO_HIGH: "variation anormale",
};

const fmt = (d: Date) => d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });

export function getLeaseListIndexationStatus(
  proposal: Pick<
    RevisionProposal,
    "indexType" | "isDue" | "scheduledDate" | "nextScheduledDate" | "effectiveDate" | "pendingRevision" | "blockReason"
  >,
): LeaseIndexationListStatus {
  const code = proposal.blockReason?.code ?? null;
  const message = proposal.blockReason?.message ?? null;

  if (!proposal.indexType || code === "NOT_INDEXED") {
    return { key: "NOT_INDEXED", label: "Non indexé", detail: null, title: null, variant: "none" };
  }
  if (code === "LEASE_INACTIVE") {
    return { key: "INACTIVE", label: "Bail inactif", detail: null, title: message, variant: "none" };
  }
  if (code === "PENDING_EXISTS" && proposal.pendingRevision) {
    return {
      key: "AWAITING_VALIDATION",
      label: "En attente de validation",
      detail: `Effet au ${fmt(proposal.pendingRevision.effectiveDate)}`,
      title: message,
      variant: "soon",
    };
  }
  if (code === "INDEX_NOT_PUBLISHED") {
    return {
      key: "WAITING_INSEE",
      label: "Attente INSEE",
      detail: proposal.scheduledDate ? `Échéance ${fmt(proposal.scheduledDate)}` : null,
      title: message,
      variant: "waiting",
    };
  }
  if (code === "NOT_DUE") {
    const next = proposal.nextScheduledDate ?? proposal.scheduledDate;
    return {
      key: "UP_TO_DATE",
      label: "À jour",
      detail: next ? `Prochaine ${fmt(next)}` : null,
      title: null,
      variant: "done",
    };
  }
  if (code === null || code === "NO_CHANGE") {
    if (proposal.isDue) {
      return {
        key: "TO_PREPARE",
        label: "À préparer",
        detail: code === "NO_CHANGE"
          ? "Sans variation"
          : proposal.scheduledDate
            ? `Échéance ${fmt(proposal.scheduledDate)}`
            : null,
        title: message,
        variant: "pending",
      };
    }
    const next = proposal.nextScheduledDate ?? proposal.scheduledDate;
    return { key: "UP_TO_DATE", label: "À jour", detail: next ? `Prochaine ${fmt(next)}` : null, title: null, variant: "done" };
  }
  return {
    key: "BLOCKED",
    label: `Bloqué : ${SHORT_BLOCK_REASONS[code] ?? "à vérifier"}`,
    detail: null,
    title: message,
    variant: "missing",
  };
}
