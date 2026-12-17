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
  /**
   * Date et preuve de demande à écrire (si `notifiedAt` est vide). Nouvelle demande datée
   * (habitation, décision B du 17/12/2026) : la date d'effet passe aussi de
   * `previousEffectiveDate` à `effectiveDate` (la date de la demande).
   */
  demand?: {
    notifiedAt: Date;
    proofId: string | null;
    datedDemand?: { previousEffectiveDate: Date; effectiveDate: Date };
  };
  /** Dernier courrier envoyé à reporter dans `notificationFileUrl`. */
  fileUrl?: string;
  /** Demande incompatible avec la date d'effet d'une révision validée (A536) : rien n'est écrit pour elle. */
  demandConflict?: string;
};

/**
 * Nouvelle demande datée inscrite sur la preuve (`evidence.datedDemand`, décision B du
 * 17/12/2026) : ancienne date d'effet et nouvelle (date de la demande), ou null.
 */
export function proofDatedDemand(evidence: unknown): { previousEffectiveDate: Date; effectiveDate: Date } | null {
  if (!evidence || typeof evidence !== "object") return null;
  const raw = (evidence as { datedDemand?: unknown }).datedDemand;
  if (!raw || typeof raw !== "object") return null;
  const { previousEffectiveDate, effectiveDate } = raw as { previousEffectiveDate?: unknown; effectiveDate?: unknown };
  if (typeof previousEffectiveDate !== "string" || typeof effectiveDate !== "string") return null;
  const previous = new Date(previousEffectiveDate);
  const next = new Date(effectiveDate);
  if (Number.isNaN(previous.getTime()) || Number.isNaN(next.getTime())) return null;
  return { previousEffectiveDate: previous, effectiveDate: next };
}

const sameInstant = (a: Date, b: Date) => a.getTime() === b.getTime();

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
    const dated = first ? proofDatedDemand(first.evidence) : null;
    if (first && dated && revision.status === "VALIDEE" && sameInstant(revision.effectiveDate, dated.previousEffectiveDate)) {
      // La date d'effet n'a pas encore été déplacée : la reprise applique la demande datée entière.
      gap.demand = { notifiedAt: first.sentAt, proofId: first.id, datedDemand: dated };
    } else if (first) {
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

// ── Réservation d'envoi (décision A du 17/12/2026) ─────────────────────────

/**
 * Durée de la réservation d'un envoi : une preuve « en cours d'envoi » (SENDING) sans
 * identifiant du prestataire, créée il y a moins de 10 minutes, bloque tout nouvel envoi de
 * la même révision ; au-delà, elle est tenue pour abandonnée (décision du 17/12/2026).
 */
export const REVISION_SEND_RESERVATION_TTL_MS = 10 * 60_000;

/**
 * Objet provisoire de la preuve qui réserve un envoi, remplacé par le vrai objet du courriel
 * juste avant l'appel à la messagerie (`fillReservedEmailDeliveryProof`). Une preuve qui le
 * porte encore n'a donc jamais été envoyée : elle peut être retirée sans perte.
 */
export const REVISION_SEND_RESERVATION_SUBJECT = "Notification de révision de loyer : envoi réservé, en préparation";

export const REVISION_SEND_IN_PROGRESS_MESSAGE =
  "Un envoi de cette notification est déjà en cours : attendez son résultat (quelques secondes) avant tout nouvel envoi. Rien n'a été envoyé.";

/** Preuve lue pour décider d'une réservation (champs utiles de `EmailDeliveryProof`). */
export type RevisionProofForReservation = {
  status: string;
  providerMessageId: string | null;
  createdAt: Date;
  sentAt: Date;
};

const formatHourFr = (date: Date) =>
  date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
const formatDayFr = (date: Date) => date.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });

/**
 * Peut-on réserver un nouvel envoi ? Règle pure appliquée sous verrou consultatif
 * (décision A du 17/12/2026). Renvoie le motif du refus, ou null.
 * - Preuve SENDING sans identifiant du prestataire de moins de 10 minutes : envoi en cours,
 *   refus. Plus ancienne : abandonnée, ignorée.
 * - Preuve acceptée (SENT, DELIVERY_DELAYED, DELIVERED, ou SENDING avec un identifiant du
 *   prestataire, « à vérifier ») de moins de 10 minutes : refus, même pour un renvoi (double
 *   clic, deux onglets). Plus ancienne : refus, sauf renvoi explicite (`resend`, bouton
 *   « Renvoyer ») — choix prudent : un second courriel ne part jamais sans le demander.
 */
export function revisionSendReservationRefusal(
  proofs: RevisionProofForReservation[],
  now: Date,
  options: { resend?: boolean } = {},
): string | null {
  const nowMs = now.getTime();
  const inProgress = proofs.some(
    (p) => p.status === "SENDING" && !p.providerMessageId && nowMs - p.createdAt.getTime() < REVISION_SEND_RESERVATION_TTL_MS,
  );
  if (inProgress) return REVISION_SEND_IN_PROGRESS_MESSAGE;
  const accepted = proofs
    .filter((p) => isAcceptedRevisionProof(p))
    .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
  const latest = accepted[0];
  if (!latest) return null;
  if (nowMs - latest.sentAt.getTime() < REVISION_SEND_RESERVATION_TTL_MS) {
    return `Cette notification vient d'être envoyée (à ${formatHourFr(latest.sentAt)}) : aucun second envoi n'est possible avant dix minutes. Rien n'a été envoyé.`;
  }
  if (!options.resend) {
    return `Une notification a déjà été envoyée pour cette révision le ${formatDayFr(latest.sentAt)} : pour l'adresser de nouveau, utilisez « Renvoyer ». Rien n'a été envoyé.`;
  }
  return null;
}

/** Dernier envoi accepté (bouton « Renvoyer » des listes), ou null. */
export function lastAcceptedRevisionSendAt(proofs: Array<Pick<RevisionProofForRecord, "status" | "providerMessageId" | "sentAt">>): Date | null {
  const accepted = proofs.filter((p) => isAcceptedRevisionProof(p)).map((p) => p.sentAt.getTime());
  return accepted.length > 0 ? new Date(Math.max(...accepted)) : null;
}
