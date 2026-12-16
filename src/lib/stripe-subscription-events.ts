/**
 * Règles uniques du webhook Stripe des abonnements MyGestia (audit Codex du
 * 16/12/2026, A183 et A184).
 *
 * - `invoiceSubscriptionId` lit l'abonnement d'une facture Stripe dans les deux
 *   formats : `invoice.subscription` (anciennes versions de l'API) et
 *   `invoice.parent.subscription_details.subscription` (API 2025-03-31.basil et
 *   suivantes, dont la version `2026-02-25.clover` de `src/lib/stripe.ts`).
 * - `decideSubscriptionEvent` dit si l'état d'un abonnement Stripe peut
 *   remplacer l'abonnement enregistré pour une société : seulement s'il s'agit
 *   de l'abonnement courant (`stripeSubscriptionId`) ou d'un abonnement plus
 *   récent et vivant. Un événement tardif sur un ancien abonnement est ignoré.
 */

type StripeRef = string | { id?: unknown } | null | undefined;

function refId(value: StripeRef): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value === "object" && typeof value.id === "string" && value.id.length > 0) {
    return value.id;
  }
  return null;
}

/** Identifiant de l'abonnement d'une facture Stripe, quel que soit le format de l'API. */
export function invoiceSubscriptionId(invoice: unknown): string | null {
  if (!invoice || typeof invoice !== "object") return null;
  const raw = invoice as {
    subscription?: StripeRef;
    parent?: { subscription_details?: { subscription?: StripeRef } | null } | null;
  };
  return refId(raw.parent?.subscription_details?.subscription) ?? refId(raw.subscription);
}

/** Statuts Stripe d'un abonnement qui peut devenir l'abonnement courant d'une société. */
const REPLACING_STATUSES = new Set(["active", "trialing", "past_due"]);
/** Statuts Stripe d'un abonnement encore en vie (non terminé). */
const ALIVE_STATUSES = new Set(["active", "trialing", "past_due", "unpaid", "incomplete", "paused"]);

export function isReplacingStripeStatus(status: string): boolean {
  return REPLACING_STATUSES.has(status);
}

export type SubscriptionEventDecision =
  | { apply: true; reason: string }
  | { apply: false; reason: string };

export interface DecideSubscriptionEventInput {
  /** Abonnement enregistré pour la société (null si aucune ligne). */
  local: { stripeSubscriptionId: string | null; status: string } | null;
  /** État Stripe de l'abonnement reçu. `created` en secondes Unix. */
  incoming: { id: string; status: string; created: number };
  /**
   * État Stripe de l'abonnement courant enregistré, lu seulement quand
   * l'abonnement reçu est différent et vivant : `null` si Stripe ne le connaît plus,
   * `undefined` s'il n'a pas été lu.
   */
  current?: { status: string; created: number } | null;
}

export function decideSubscriptionEvent(input: DecideSubscriptionEventInput): SubscriptionEventDecision {
  const { local, incoming, current } = input;
  if (!local || !local.stripeSubscriptionId) {
    return { apply: true, reason: "aucun abonnement Stripe enregistré pour la société" };
  }
  if (local.stripeSubscriptionId === incoming.id) {
    return { apply: true, reason: "abonnement courant" };
  }
  if (!isReplacingStripeStatus(incoming.status)) {
    return {
      apply: false,
      reason: `autre abonnement que l'abonnement courant ${local.stripeSubscriptionId}, au statut ${incoming.status}`,
    };
  }
  if (local.status === "CANCELED") {
    return { apply: true, reason: "nouvel abonnement après la résiliation de l'abonnement courant" };
  }
  if (current === undefined) {
    return { apply: false, reason: "abonnement courant non vérifié auprès de Stripe" };
  }
  if (current === null || !ALIVE_STATUSES.has(current.status)) {
    return { apply: true, reason: "l'abonnement courant est terminé chez Stripe" };
  }
  if (incoming.created > current.created) {
    return { apply: true, reason: "abonnement plus récent que l'abonnement courant" };
  }
  return {
    apply: false,
    reason: `abonnement antérieur à l'abonnement courant ${local.stripeSubscriptionId}, toujours actif`,
  };
}

/** Faut-il lire l'abonnement courant chez Stripe pour trancher ? */
export function needsCurrentSubscriptionCheck(
  local: { stripeSubscriptionId: string | null; status: string } | null,
  incoming: { id: string; status: string }
): local is { stripeSubscriptionId: string; status: string } {
  return Boolean(
    local?.stripeSubscriptionId &&
      local.stripeSubscriptionId !== incoming.id &&
      local.status !== "CANCELED" &&
      isReplacingStripeStatus(incoming.status)
  );
}

/** Conflit d'écriture : l'abonnement enregistré a changé entre la lecture et l'écriture. */
export class StripeSubscriptionConflictError extends Error {
  constructor(societyId: string) {
    super(`L'abonnement de la société ${societyId} a changé pendant le traitement de l'événement Stripe.`);
    this.name = "StripeSubscriptionConflictError";
  }
}
