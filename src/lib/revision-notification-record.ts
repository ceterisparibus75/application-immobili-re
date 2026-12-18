// Enregistrement d'une notification de révision déjà envoyée — règle pure, partagée par
// l'indicateur des listes (`getSocietyRevisions`) et la reprise
// (`resumeRevisionNotificationRecord`). Audit A538 et relecture R13 du 16/12/2026.

import type { IndexationRegime } from "@/generated/prisma/client";
import { isEmailNotificationADemand, notificationAfterEffectError } from "@/lib/rent-revision-proposal";
import { EMAIL_PROOF_RESERVATION_SUBJECT, EMAIL_PROOF_RESERVATION_TTL_MS } from "@/lib/email-delivery-proof-filters";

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

/**
 * Date de référence de l'envoi inscrite sur la preuve (`evidence.referenceDate`, relecture
 * R15) : prise une seule fois, à la réservation, elle date le courrier, la demande
 * (`notifiedAt`) et la nouvelle date d'effet d'une demande datée, même si l'envoi passe
 * minuit. Absente (envois antérieurs) : null, la date d'envoi de la preuve s'applique.
 */
export function proofReferenceDate(evidence: unknown): Date | null {
  if (!evidence || typeof evidence !== "object") return null;
  const raw = (evidence as { referenceDate?: unknown }).referenceDate;
  if (typeof raw !== "string") return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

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
    const notifiedAt = first ? (proofReferenceDate(first.evidence) ?? first.sentAt) : null;
    if (first && notifiedAt && dated && revision.status === "VALIDEE" && sameInstant(revision.effectiveDate, dated.previousEffectiveDate)) {
      // La date d'effet n'a pas encore été déplacée : la reprise applique la demande datée entière.
      gap.demand = { notifiedAt, proofId: first.id, datedDemand: dated };
    } else if (first && notifiedAt) {
      const conflict = notificationAfterEffectError({
        regime: revision.regime,
        status: revision.status,
        effectiveDate: revision.effectiveDate,
        notifiedAt,
      });
      if (conflict) gap.demandConflict = conflict;
      else gap.demand = { notifiedAt, proofId: first.id };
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

// ── Réservation d'envoi (décision A du 17/12/2026, relecture R15) ──────────

/**
 * Durée de la réservation d'un envoi : une preuve qui RÉSERVE un envoi (objet provisoire
 * `REVISION_SEND_RESERVATION_SUBJECT`, jamais complétée) créée il y a moins de 10 minutes
 * bloque tout nouvel envoi de la même révision ; au-delà, elle est tenue pour abandonnée
 * (décision du 17/12/2026). La règle des 10 minutes ne vaut QUE pour ces réservations
 * (relecture R15) : une preuve complétée a été transmise à la messagerie.
 */
export const REVISION_SEND_RESERVATION_TTL_MS = EMAIL_PROOF_RESERVATION_TTL_MS;

/**
 * Durée pendant laquelle « Renvoyer » reprend une preuve à l'issue incertaine avec la même
 * clé d'idempotence (`mygestia-proof-<id>`) : la messagerie (Resend) écarte le doublon si le
 * premier courriel est parti. La clé expire chez Resend 24 heures après son premier usage ;
 * la fenêtre est de 23 heures (relecture R16 m4 : une heure de marge, pour qu'une reprise
 * lancée en fin de fenêtre n'arrive jamais après l'expiration). Au-delà, « Renvoyer » crée un
 * nouvel envoi (décision de l'utilisateur du 17/12/2026, relecture R15).
 */
export const REVISION_UNCERTAIN_RETRY_WINDOW_MS = 23 * 60 * 60_000;

/**
 * Objet provisoire de la preuve qui réserve un envoi, remplacé par le vrai objet du courriel
 * juste avant l'appel à la messagerie (`fillReservedEmailDeliveryProof`). Une preuve qui le
 * porte encore n'a donc jamais été envoyée : elle peut être retirée sans perte, et elle
 * n'apparaît pas dans le registre des preuves (`notReservationProofWhere`).
 */
export const REVISION_SEND_RESERVATION_SUBJECT = EMAIL_PROOF_RESERVATION_SUBJECT;

export const REVISION_SEND_IN_PROGRESS_MESSAGE =
  "Un envoi de cette notification est déjà en cours : attendez son résultat (quelques secondes) avant tout nouvel envoi. Rien n'a été envoyé.";

/** Preuve lue pour décider d'une réservation (champs utiles de `EmailDeliveryProof`). */
export type RevisionProofForReservation = {
  id?: string | null;
  status: string;
  providerMessageId: string | null;
  createdAt: Date;
  sentAt: Date;
  /** Objet : l'objet provisoire distingue une réservation jamais complétée d'un envoi transmis. */
  subject?: string | null;
  /**
   * Motif inscrit (« Issue incertaine… ») : absent sur une preuve complétée, l'envoi attend
   * encore la réponse de la messagerie (relecture R16 m3).
   */
  errorMessage?: string | null;
};

/** Réservation jamais complétée : objet provisoire, en cours d'envoi, sans identifiant du prestataire. */
export function isUnfilledReservation(proof: Pick<RevisionProofForReservation, "status" | "providerMessageId" | "subject">): boolean {
  return proof.status === "SENDING" && !proof.providerMessageId && proof.subject === REVISION_SEND_RESERVATION_SUBJECT;
}

/** Envoi transmis à la messagerie dont l'issue est incertaine : complété, en cours d'envoi, sans identifiant. */
export function isUncertainSentProof(proof: Pick<RevisionProofForReservation, "status" | "providerMessageId" | "subject">): boolean {
  return proof.status === "SENDING" && !proof.providerMessageId && proof.subject !== REVISION_SEND_RESERVATION_SUBJECT;
}

const formatHourFr = (date: Date) =>
  date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
const formatDayFr = (date: Date) => date.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });

/** Décision de réservation : refus (motif), nouvel envoi, ou reprise de la preuve incertaine (même clé). */
export type RevisionSendReservationDecision =
  | { kind: "refuse"; error: string }
  | { kind: "new" }
  | { kind: "retry"; proofId: string };

/**
 * Peut-on réserver un envoi ? Règle pure appliquée sous verrou consultatif (décision A du
 * 17/12/2026, relecture R15 et décision « Renvoyer » du 17/12/2026).
 * - Réservation jamais complétée (objet provisoire) de moins de 10 minutes : envoi en cours,
 *   refus. Plus ancienne : abandonnée, ignorée.
 * - Envoi accepté (SENT, DELIVERY_DELAYED, DELIVERED, ou SENDING avec identifiant du
 *   prestataire) de moins de 10 minutes : refus, même pour un renvoi (double clic, deux onglets).
 * - Envoi complété à l'issue incertaine (SENDING sans identifiant, objet réel), plus récent que
 *   le dernier envoi accepté : refus sans « Renvoyer ». Avec « Renvoyer » : dans les 23 heures
 *   qui suivent son envoi, reprise de LA MÊME preuve (même clé d'idempotence, la messagerie
 *   écarte le doublon) ; au-delà, nouvel envoi.
 * - Envoi accepté plus ancien : refus, sauf renvoi explicite (« Renvoyer ») — nouvel envoi.
 */
export function revisionSendReservationDecision(
  proofs: RevisionProofForReservation[],
  now: Date,
  options: { resend?: boolean } = {},
): RevisionSendReservationDecision {
  const nowMs = now.getTime();
  const inProgress = proofs.some(
    (p) => isUnfilledReservation(p) && nowMs - p.createdAt.getTime() < REVISION_SEND_RESERVATION_TTL_MS,
  );
  if (inProgress) return { kind: "refuse", error: REVISION_SEND_IN_PROGRESS_MESSAGE };
  // Relecture R16 (m3) : preuve complétée sans motif depuis moins de 10 minutes = la réponse
  // de la messagerie est attendue. Ni « Notifier » ni « Renvoyer » (qui recevrait un 409
  // « requête concurrente ») : envoi en cours.
  const awaitingResponse = proofs.some(
    (p) => isUncertainSentProof(p) && !p.errorMessage && nowMs - p.sentAt.getTime() < REVISION_SEND_RESERVATION_TTL_MS,
  );
  if (awaitingResponse) return { kind: "refuse", error: REVISION_SEND_IN_PROGRESS_MESSAGE };
  const latestAccepted = proofs
    .filter((p) => isAcceptedRevisionProof(p))
    .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime())[0];
  if (latestAccepted && nowMs - latestAccepted.sentAt.getTime() < REVISION_SEND_RESERVATION_TTL_MS) {
    return {
      kind: "refuse",
      error: `Cette notification vient d'être envoyée (à ${formatHourFr(latestAccepted.sentAt)}) : aucun second envoi n'est possible avant dix minutes. Rien n'a été envoyé.`,
    };
  }
  const latestUncertain = proofs
    .filter((p) => isUncertainSentProof(p))
    .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime())[0];
  if (latestUncertain && (!latestAccepted || latestUncertain.sentAt.getTime() > latestAccepted.sentAt.getTime())) {
    const withinWindow = nowMs - latestUncertain.sentAt.getTime() < REVISION_UNCERTAIN_RETRY_WINDOW_MS;
    if (!options.resend) {
      return {
        kind: "refuse",
        error: `L'issue de l'envoi du ${formatDayFr(latestUncertain.sentAt)} à ${formatHourFr(latestUncertain.sentAt)} est incertaine : le courriel a pu partir. Pour l'adresser, utilisez « Renvoyer » : ${withinWindow ? "dans les 23 heures qui suivent cet envoi, le renvoi reprend le même envoi et la messagerie écarte le doublon si le premier est parti" : "plus de 23 heures après cet envoi, le renvoi est un nouvel envoi"}. Rien n'a été envoyé.`,
      };
    }
    if (withinWindow && latestUncertain.id) return { kind: "retry", proofId: latestUncertain.id };
    return { kind: "new" };
  }
  if (!latestAccepted) return { kind: "new" };
  if (!options.resend) {
    return {
      kind: "refuse",
      error: `Une notification a déjà été envoyée pour cette révision le ${formatDayFr(latestAccepted.sentAt)} : pour l'adresser de nouveau, utilisez « Renvoyer ». Rien n'a été envoyé.`,
    };
  }
  return { kind: "new" };
}

/** Motif du refus de réservation, ou null (réservation ou reprise permise). */
export function revisionSendReservationRefusal(
  proofs: RevisionProofForReservation[],
  now: Date,
  options: { resend?: boolean } = {},
): string | null {
  const decision = revisionSendReservationDecision(proofs, now, options);
  return decision.kind === "refuse" ? decision.error : null;
}

/** Dernier envoi accepté (bouton « Renvoyer » des listes), ou null. */
export function lastAcceptedRevisionSendAt(proofs: Array<Pick<RevisionProofForRecord, "status" | "providerMessageId" | "sentAt">>): Date | null {
  const accepted = proofs.filter((p) => isAcceptedRevisionProof(p)).map((p) => p.sentAt.getTime());
  return accepted.length > 0 ? new Date(Math.max(...accepted)) : null;
}

/**
 * « Marquer notifiée » en nouvelle demande datée (relecture R16, I2) : la date saisie ne doit
 * jamais effacer en silence une demande envoyée par l'application. Règle pure :
 * - demande acceptée par la messagerie, pas encore enregistrée, datée (date de référence) au
 *   plus tard le jour saisi → refus, « Reprendre l'enregistrement » (sinon la révision
 *   prendrait effet à la date saisie et le loyer révisé entre les deux serait perdu) ;
 * - envoi en préparation ou en attente de la réponse de la messagerie → refus ;
 * - envoi à l'issue incertaine de moins de 23 heures (encore repris sous la même clé par
 *   « Renvoyer ») → refus ; plus ancien → accepté, avec un avertissement.
 */
export function markDatedDemandProofCheck(
  revision: { notifiedAt: Date | null },
  proofs: Array<RevisionProofForReservation & { id: string; evidence: unknown }>,
  enteredDate: Date,
  now: Date,
): { error?: string; warning?: string } {
  if (revision.notifiedAt) return {};
  const nowMs = now.getTime();
  const parisDay = (date: Date) => date.toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
  const acceptedDemandDates = proofs
    .filter((p) => isAcceptedRevisionProof(p) && proofIsDemand(p.evidence))
    .map((p) => proofReferenceDate(p.evidence) ?? p.sentAt)
    .sort((a, b) => a.getTime() - b.getTime());
  const firstDemand = acceptedDemandDates[0];
  if (firstDemand && parisDay(firstDemand) <= parisDay(enteredDate)) {
    return {
      error: `Une demande envoyée par courriel le ${formatDayFr(firstDemand)} a été acceptée par la messagerie mais n'est pas encore enregistrée : utilisez « Reprendre l'enregistrement ». La date saisie (${formatDayFr(enteredDate)}) la remplacerait et la révision prendrait effet plus tard. Rien n'a été enregistré.`,
    };
  }
  const busy = proofs.some(
    (p) =>
      (isUnfilledReservation(p) && nowMs - p.createdAt.getTime() < REVISION_SEND_RESERVATION_TTL_MS) ||
      (isUncertainSentProof(p) && !p.errorMessage && nowMs - p.sentAt.getTime() < REVISION_SEND_RESERVATION_TTL_MS),
  );
  if (busy) {
    return { error: "Un envoi par courriel de cette révision est en cours : attendez son résultat avant de saisir une date. Rien n'a été enregistré." };
  }
  const uncertain = proofs
    .filter((p) => isUncertainSentProof(p))
    .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime())[0];
  if (uncertain && nowMs - uncertain.sentAt.getTime() < REVISION_UNCERTAIN_RETRY_WINDOW_MS) {
    return {
      error: `L'envoi par courriel du ${formatDayFr(uncertain.sentAt)} a une issue incertaine : il a pu partir. Vérifiez sa preuve d'envoi ; s'il est confirmé, utilisez « Reprendre l'enregistrement ». Rien n'a été enregistré.`,
    };
  }
  if (uncertain) {
    return {
      warning: `L'envoi par courriel du ${formatDayFr(uncertain.sentAt)} reste à l'issue incertaine : s'il est confirmé plus tard, la date saisie reste celle de la demande.`,
    };
  }
  return {};
}
