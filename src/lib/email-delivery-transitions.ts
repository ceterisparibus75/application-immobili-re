import type { EmailDeliveryProofStatus } from "@/generated/prisma/client";

/**
 * Transitions des preuves d'envoi des courriels (événements Resend) — audit
 * Codex du 16/12/2026, A228 et A229. Même modèle que `signature-transitions.ts`
 * (DocuSign).
 *
 * Resend peut livrer ses événements en retard, en double ou dans le désordre :
 * un « retardé » de 08 h 15 reçu après le « livré » de 08 h 20 ne doit pas faire
 * repasser la preuve à « Livraison retardée ». Règles, communes aux preuves
 * génériques (`EmailDeliveryProof`) et aux preuves des décomptes de charges
 * (`ChargeStatementDelivery`, mêmes statuts) :
 * - rang : SENDING (0, preuve créée avant l'appel à Resend — A230) < SENT (1) < DELIVERY_DELAYED (2) < DELIVERED (3) < BOUNCED = COMPLAINED = FAILED (4) ;
 * - BOUNCED, COMPLAINED et FAILED sont terminaux : plus aucune transition
 *   (un rejet ou une plainte peut suivre une livraison ; l'inverse est ignoré) ;
 * - une transition n'est appliquée que vers un rang strictement supérieur ;
 * - un événement plus ancien que le dernier appliqué (`lastEventAt`, qui ne
 *   retient plus que les événements appliqués) est ignoré ;
 * - l'écriture est conditionnelle (`updateMany` filtré sur le statut courant et
 *   `lastEventAt`) : deux événements simultanés ne peuvent pas se contredire ;
 * - chaque événement reçu, appliqué ou non, entre dans l'historique (une fois
 *   par preuve et par identifiant d'événement).
 *
 * Événements traités (liste `WebhookEvent` du SDK resend 6.12) : `email.sent`,
 * `email.delivery_delayed`, `email.delivered`, `email.bounced`,
 * `email.complained`, `email.failed` (échec d'envoi chez Resend) et
 * `email.suppressed` (adresse sur la liste de suppression : rien n'est parti),
 * ces deux derniers en statut « Échec » avec le motif. Les autres (`email.opened`,
 * `email.clicked`, `email.scheduled`…) sont ignorés.
 */

export type DeliveryStatus = EmailDeliveryProofStatus;

export const DELIVERY_STATUS_RANK: Record<DeliveryStatus, number> = {
  SENDING: 0,
  SENT: 1,
  DELIVERY_DELAYED: 2,
  DELIVERED: 3,
  BOUNCED: 4,
  COMPLAINED: 4,
  FAILED: 4,
};

export const TERMINAL_DELIVERY_STATUSES: readonly DeliveryStatus[] = ["BOUNCED", "COMPLAINED", "FAILED"];

/** Statuts d'échec : registre, récapitulatif quotidien, factures en échec d'envoi. */
export const FAILED_DELIVERY_STATUSES: readonly DeliveryStatus[] = ["BOUNCED", "COMPLAINED", "FAILED"];

export function isTerminalDeliveryStatus(status: DeliveryStatus): boolean {
  return TERMINAL_DELIVERY_STATUSES.includes(status);
}

/** Statuts depuis lesquels `next` peut être atteint. */
export function deliveryStatusPredecessors(next: DeliveryStatus): DeliveryStatus[] {
  const rank = DELIVERY_STATUS_RANK[next];
  return (Object.keys(DELIVERY_STATUS_RANK) as DeliveryStatus[]).filter(
    (status) => !isTerminalDeliveryStatus(status) && DELIVERY_STATUS_RANK[status] < rank,
  );
}

export function canTransitionDeliveryStatus(current: DeliveryStatus, next: DeliveryStatus): boolean {
  return deliveryStatusPredecessors(next).includes(current);
}

export type DeliveryDateField = "deliveredAt" | "bouncedAt" | "complainedAt" | "deliveryDelayedAt";

export type DeliveryEventTransition = {
  next: DeliveryStatus;
  /** Colonne d'horodatage propre à l'événement (absente pour sent / failed / suppressed). */
  dateField: DeliveryDateField | null;
  /** Motif affiché pour un échec. */
  errorMessage: string | null;
};

/** Événements Resend qui concernent la remise d'un courriel envoyé. */
export const HANDLED_DELIVERY_EVENT_TYPES = [
  "email.sent",
  "email.delivery_delayed",
  "email.delivered",
  "email.bounced",
  "email.complained",
  "email.failed",
  "email.suppressed",
] as const;

function nestedMessage(data: Record<string, unknown> | undefined, key: string, field: string): string | null {
  const value = data?.[key];
  if (!value || typeof value !== "object") return null;
  const text = (value as Record<string, unknown>)[field];
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

/** Événement Resend → transition demandée ; null si l'événement ne concerne pas la remise. */
export function deliveryEventTransition(
  type: string,
  data?: Record<string, unknown>,
): DeliveryEventTransition | null {
  switch (type) {
    case "email.sent":
      return { next: "SENT", dateField: null, errorMessage: null };
    case "email.delivery_delayed":
      return { next: "DELIVERY_DELAYED", dateField: "deliveryDelayedAt", errorMessage: null };
    case "email.delivered":
      return { next: "DELIVERED", dateField: "deliveredAt", errorMessage: null };
    case "email.bounced": {
      const reason = nestedMessage(data, "bounce", "message");
      return { next: "BOUNCED", dateField: "bouncedAt", errorMessage: reason ? `Rejeté par le serveur du destinataire : ${reason}` : null };
    }
    case "email.complained":
      return { next: "COMPLAINED", dateField: "complainedAt", errorMessage: "Le destinataire a signalé le courriel comme indésirable" };
    case "email.failed": {
      const reason = nestedMessage(data, "failed", "reason");
      return { next: "FAILED", dateField: null, errorMessage: `Échec de l'envoi chez Resend${reason ? ` : ${reason}` : ""}` };
    }
    case "email.suppressed": {
      const reason = nestedMessage(data, "suppressed", "message");
      return {
        next: "FAILED",
        dateField: null,
        errorMessage: `Adresse sur la liste de suppression de Resend : courriel non envoyé${reason ? ` (${reason})` : ""}`,
      };
    }
    default:
      return null;
  }
}

/** Filtre conditionnel d'une transition (statut prédécesseur et horodatage non antérieur). */
export function deliveryTransitionWhere(ids: string[], next: DeliveryStatus, eventAt: Date) {
  return {
    id: { in: ids },
    status: { in: deliveryStatusPredecessors(next) },
    OR: [{ lastEventAt: null }, { lastEventAt: { lte: eventAt } }],
  };
}

/** Données d'une transition appliquée. */
export function deliveryTransitionData(type: string, transition: DeliveryEventTransition, eventAt: Date) {
  return {
    status: transition.next,
    lastEventAt: eventAt,
    lastEventType: type,
    ...(transition.dateField ? { [transition.dateField]: eventAt } : {}),
    ...(transition.errorMessage ? { errorMessage: transition.errorMessage } : {}),
  };
}

/** Identifiant Resend du courriel concerné par un événement. */
export function resendMessageId(event: { data?: Record<string, unknown> }): string | null {
  const raw = event.data?.email_id ?? event.data?.emailId ?? event.data?.id;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/** Date de l'événement (`created_at`), ou maintenant si absente ou invalide. */
export function resendEventDate(event: { created_at?: string }): Date {
  const date = event.created_at ? new Date(event.created_at) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

/**
 * Tags Resend qui portent l'identifiant local de la preuve (A230) : la preuve
 * est créée avant l'appel à Resend et son identifiant part avec le courriel ;
 * un événement reçu avant le rattachement de l'identifiant Resend la retrouve.
 * Valeurs autorisées par Resend : lettres ASCII, chiffres, « _ » et « - ».
 */
export const EMAIL_PROOF_TAG = "mygestia_proof";
export const CHARGE_DELIVERY_TAG = "mygestia_charge_delivery";
/**
 * Tag posé quand la preuve n'a pas pu être créée avant l'envoi (contre-audit
 * A230) : un événement de ce courriel reçu avant la création tardive de la
 * preuve est conservé, puis rattaché à la preuve dès sa création.
 */
export const EMAIL_PROOF_PENDING_TAG = "mygestia_proof_pending";

/** Valeur d'un tag dans un événement Resend (`tags` en objet, ou en liste `{ name, value }`). */
export function resendTag(event: { data?: Record<string, unknown> }, name: string): string | null {
  const tags = event.data?.tags;
  let value: unknown = null;
  if (Array.isArray(tags)) {
    value = (tags as Array<{ name?: unknown; value?: unknown }>).find((tag) => tag?.name === name)?.value ?? null;
  } else if (tags && typeof tags === "object") {
    value = (tags as Record<string, unknown>)[name];
  }
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value) ? value : null;
}
