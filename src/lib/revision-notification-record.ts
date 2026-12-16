// Enregistrement d'une notification de révision déjà envoyée — règle pure, partagée par
// l'indicateur des listes (`getSocietyRevisions`) et la reprise
// (`resumeRevisionNotificationRecord`). Audit A538 et relecture R13 du 16/12/2026.

import type { IndexationRegime } from "@/generated/prisma/client";
import { isEmailNotificationADemand, notificationAfterEffectError } from "@/lib/rent-revision-proposal";

/** Preuve d'envoi lue pour la reprise (champs utiles de `EmailDeliveryProof`). */
export type RevisionProofForRecord = {
  id: string | null;
  sentAt: Date;
  status: string;
  providerMessageId: string | null;
  attachmentStoragePath: string | null;
  evidence: unknown;
};

/** Statuts d'un courriel accepté par la messagerie. BOUNCED, COMPLAINED et FAILED sont exclus. */
const ACCEPTED_STATUSES = new Set(["SENT", "DELIVERY_DELAYED", "DELIVERED"]);

/** Statuts lus en base pour la reprise (SENDING : retenu seulement avec un identifiant du prestataire). */
export const RECORD_CANDIDATE_STATUSES = ["SENDING", "SENT", "DELIVERY_DELAYED", "DELIVERED"] as const;

/**
 * Courriel accepté : SENT, DELIVERY_DELAYED ou DELIVERED, ou SENDING avec un identifiant
 * du prestataire (le marquage SENT a échoué après l'acceptation). Rejet (BOUNCED), plainte
 * (COMPLAINED) et échec (FAILED) ne comptent jamais.
 */
export function isAcceptedRevisionProof(proof: Pick<RevisionProofForRecord, "status" | "providerMessageId">): boolean {
  if (ACCEPTED_STATUSES.has(proof.status)) return true;
  return proof.status === "SENDING" && Boolean(proof.providerMessageId);
}

/**
 * Le courriel de cette preuve valait-il demande ? Lu sur la preuve elle-même, jamais sur
 * le régime actuel du bail : `evidence.isDemand` (envois depuis le 16/12/2026), sinon le
 * régime inscrit à l'envoi (`evidence.regime`), sinon non (choix prudent).
 */
export function proofIsDemand(evidence: unknown): boolean {
  if (!evidence || typeof evidence !== "object") return false;
  const record = evidence as { isDemand?: unknown; regime?: unknown };
  if (typeof record.isDemand === "boolean") return record.isDemand;
  if (typeof record.regime === "string") return isEmailNotificationADemand(record.regime as IndexationRegime);
  return false;
}

export type RevisionRecordGap = {
  /** Date et preuve de demande à écrire (si `notifiedAt` est vide). */
  demand?: { notifiedAt: Date; proofId: string | null };
  /** Dernier courrier envoyé à reporter dans `notificationFileUrl`. */
  fileUrl?: string;
  /** Demande incompatible avec la date d'effet d'une révision validée (A536) : rien n'est écrit pour elle. */
  demandConflict?: string;
};

/** Ce que les preuves acceptées disent et que la révision ne reflète pas encore. */
export function computeRevisionRecordGap(
  revision: {
    status: string;
    regime: IndexationRegime;
    effectiveDate: Date;
    notifiedAt: Date | null;
    notificationFileUrl: string | null;
  },
  proofs: RevisionProofForRecord[],
): RevisionRecordGap {
  const accepted = proofs.filter(isAcceptedRevisionProof).sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
  const gap: RevisionRecordGap = {};
  if (!revision.notifiedAt) {
    const first = accepted.find((p) => proofIsDemand(p.evidence));
    if (first) {
      const conflict = notificationAfterEffectError({
        regime: revision.regime,
        status: revision.status,
        effectiveDate: revision.effectiveDate,
        notifiedAt: first.sentAt,
      });
      if (conflict) gap.demandConflict = conflict;
      else gap.demand = { notifiedAt: first.sentAt, proofId: first.id };
    }
  }
  const lastPath = [...accepted].reverse().find((p) => p.attachmentStoragePath)?.attachmentStoragePath ?? null;
  if (lastPath && lastPath !== revision.notificationFileUrl) gap.fileUrl = lastPath;
  return gap;
}

/** Indicateur « Reprendre l'enregistrement » : une écriture reste à faire. */
export function hasRevisionRecordGap(gap: RevisionRecordGap): boolean {
  return Boolean(gap.demand || gap.fileUrl);
}
