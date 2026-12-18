/**
 * État d'un abonnement relu chez Stripe, traduit dans les colonnes de `Subscription`
 * (audit externe du 15/12/2026, A308).
 *
 * Avant : la synchronisation à l'affichage n'écrivait en base que si le statut, le
 * plan ou le prix changeait. Une nouvelle échéance ou une résiliation prévue relue chez
 * Stripe s'affichait, puis disparaissait à la consultation suivante si Stripe ne
 * répondait plus (repli sur des dates périmées quand le webhook avait été manqué).
 * Désormais les dates (fin de période, fin d'essai, résiliation prévue) entrent dans
 * la comparaison : tout écart est enregistré.
 */
import type Stripe from "stripe";
import { planIdFromPriceId, type PlanId } from "@/lib/stripe";

export type LocalSubscriptionStatus = "TRIALING" | "ACTIVE" | "PAST_DUE" | "CANCELED" | "UNPAID" | "INCOMPLETE";

const STATUS_MAP: Record<string, LocalSubscriptionStatus> = {
  trialing: "TRIALING",
  active: "ACTIVE",
  past_due: "PAST_DUE",
  canceled: "CANCELED",
  unpaid: "UNPAID",
  incomplete: "INCOMPLETE",
  incomplete_expired: "CANCELED",
  // Abonnement suspendu (essai terminé sans moyen de paiement) : il n'est PAS résilié
  // et peut reprendre. Statut existant le plus proche : impayé (accès suspendu), jamais
  // CANCELED — qui ouvrirait une nouvelle souscription et une double facturation.
  paused: "UNPAID",
};

/** Statut local d'un statut Stripe (inconnu → INCOMPLETE). */
export function mapStripeSubscriptionStatus(status: string | null | undefined): LocalSubscriptionStatus {
  return STATUS_MAP[status ?? ""] ?? "INCOMPLETE";
}

/**
 * Statuts Stripe d'un contrat encore facturable ou susceptible de reprendre : tant qu'un
 * abonnement du client est dans l'un d'eux, aucune nouvelle souscription n'est ouverte
 * (relecture adverse de A307, double facturation).
 */
const BILLABLE_STATUSES = new Set(["active", "trialing", "past_due", "unpaid", "paused"]);
export function isBillableStripeStatus(status: string | null | undefined): boolean {
  return BILLABLE_STATUSES.has(status ?? "");
}

/** Statuts Stripe d'un contrat terminé : une nouvelle souscription est nécessaire (A307). */
export function isEndedStripeStatus(status: string | null | undefined): boolean {
  return status === "canceled" || status === "incomplete_expired";
}

export interface StripeSubscriptionState {
  planId: PlanId;
  status: LocalSubscriptionStatus;
  stripePriceId: string | null;
  currentPeriodEnd: Date | null;
  trialEnd: Date | null;
  cancelAt: Date | null;
}

type StripeSubscriptionLike = Pick<Stripe.Subscription, "status"> & {
  items?: { data?: Array<{ price?: { id?: string | null } | null; current_period_end?: unknown }> } | null;
  metadata?: Stripe.Metadata | null;
  trial_end?: number | null;
  cancel_at?: number | null;
  cancel_at_period_end?: boolean | null;
};

function fromUnix(value: unknown): Date | null {
  return typeof value === "number" ? new Date(value * 1000) : null;
}

/** Traduit l'abonnement Stripe relu (plan déduit du prix, sinon de la métadonnée, sinon `fallbackPlanId`). */
export function stripeSubscriptionState(
  stripeSub: StripeSubscriptionLike,
  fallbackPlanId: string
): StripeSubscriptionState {
  const item = stripeSub.items?.data?.[0];
  const priceId = item?.price?.id ?? null;
  const planId = (priceId ? planIdFromPriceId(priceId) : null)
    ?? (stripeSub.metadata?.planId as PlanId | undefined)
    ?? (fallbackPlanId as PlanId);
  return {
    planId,
    status: mapStripeSubscriptionStatus(stripeSub.status),
    stripePriceId: priceId,
    // Stripe 22 : la période est portée par l'élément de l'abonnement.
    currentPeriodEnd: fromUnix(item?.current_period_end),
    trialEnd: fromUnix(stripeSub.trial_end),
    // Résiliation programmée : date de fin connue (`cancel_at`), sinon fin de la période
    // en cours quand seul `cancel_at_period_end` est posé (décision « Autoriser dès
    // résiliation » du 17/12/2026 : le rattachement en dépend).
    cancelAt: fromUnix(stripeSub.cancel_at) ?? (stripeSub.cancel_at_period_end ? fromUnix(item?.current_period_end) : null),
  };
}

function sameDate(a: Date | null | undefined, b: Date | null | undefined): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

/** L'état relu chez Stripe diffère-t-il de la base (plan, statut, prix ou dates) ? */
export function subscriptionStateChanged(
  local: {
    planId: string;
    status: string;
    stripePriceId: string | null;
    currentPeriodEnd: Date | null;
    trialEnd: Date | null;
    cancelAt: Date | null;
  },
  state: StripeSubscriptionState
): boolean {
  return (
    state.planId !== local.planId ||
    state.status !== local.status ||
    (state.stripePriceId !== null && state.stripePriceId !== local.stripePriceId) ||
    !sameDate(state.currentPeriodEnd, local.currentPeriodEnd) ||
    !sameDate(state.trialEnd, local.trialEnd) ||
    !sameDate(state.cancelAt, local.cancelAt)
  );
}
