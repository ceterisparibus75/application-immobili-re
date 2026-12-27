import { NextRequest, NextResponse } from "next/server";
import { getStripe, planIdFromPriceId } from "@/lib/stripe";
import { prisma } from "@/lib/prisma";
import type Stripe from "stripe";
import { env } from "@/lib/env";
import { enforceWebhookRateLimit } from "@/lib/webhook-rate-limit";
import {
  decideSubscriptionEvent,
  invoiceSubscriptionId,
  needsCurrentSubscriptionCheck,
  StripeSubscriptionConflictError,
} from "@/lib/stripe-subscription-events";
import { invalidateApiAccessCache } from "@/lib/public-api/access-cache";
import { mapStripeSubscriptionStatus } from "@/lib/stripe-subscription-state";
import {
  hasContractInProgress,
  isCancellationScheduled,
  isLivePaidSubscription,
  loadOwnerScopeForSociety,
  PLAN_RANK,
  societiesLosingCoverage,
  type OwnerScope,
} from "@/lib/subscription-coverage";
import type { PlanId } from "@/lib/stripe";
import { reportError } from "@/lib/non-blocking-log";
import { billingOwnerKey, releaseBillingChangesAwaitingWebhook } from "@/lib/society-subscription";

/** Événements traités ci-dessous, qui peuvent changer l'abonnement d'une société. */
const SUBSCRIPTION_EVENT_TYPES = new Set<string>([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.payment_failed",
  "invoice.payment_succeeded",
  "invoice.paid",
]);

export const maxDuration = 180;

export async function POST(request: NextRequest) {
  const rateLimitResponse = await enforceWebhookRateLimit(request, "stripe");
  if (rateLimitResponse) return rateLimitResponse;

  const body = await request.text();
  const signature = request.headers.get("stripe-signature");

  if (!signature || !env.STRIPE_WEBHOOK_SECRET) {
    return NextResponse.json(
      { error: "Missing signature or webhook secret" },
      { status: 400 }
    );
  }

  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(
      body,
      signature,
      env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error("[stripe-webhook] Signature verification failed:", err);
    return NextResponse.json(
      { error: "Invalid signature" },
      { status: 400 }
    );
  }

  try {
    switch (event.type) {
      case "checkout.session.completed":
        if (event.data.object.metadata?.postalId) {
          const { fulfillPostal } = await import("@/lib/postal/payment");
          await fulfillPostal(event.data.object);
          return NextResponse.json({ received: true });
        }
        await handleCheckoutCompleted(event, event.data.object as Stripe.Checkout.Session);
        break;
      case "customer.subscription.created":
      case "customer.subscription.updated":
        await handleSubscriptionUpdate(event, event.data.object as Stripe.Subscription);
        break;
      case "customer.subscription.deleted":
        await handleSubscriptionDeleted(event, event.data.object as Stripe.Subscription);
        break;
      case "invoice.payment_failed":
      case "invoice.payment_succeeded":
      case "invoice.paid":
        await handleInvoiceEvent(event, event.data.object);
        break;
      default:
        break;
    }
    // Abonnement susceptible d'avoir changé : contrôle d'offre de l'API publique
    // remis à zéro pour toutes les sociétés (un abonnement de groupe en couvre plusieurs).
    if (SUBSCRIPTION_EVENT_TYPES.has(event.type)) await invalidateApiAccessCache();
  } catch (err) {
    console.error(`[stripe-webhook] Error handling ${event.type}:`, err);
    return NextResponse.json(
      { error: "Webhook handler failed" },
      { status: 500 }
    );
  }

  return NextResponse.json({ received: true });
}

// ─── Helpers pour extraire les periodes depuis les items ───────────────────

function getItemPeriod(subscription: Stripe.Subscription): {
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
} {
  const item = subscription.items?.data?.[0];
  if (!item) return { currentPeriodStart: null, currentPeriodEnd: null };
  // Stripe v22 : current_period_start / current_period_end sur les items
  const raw = item as unknown as Record<string, unknown>;
  const start = typeof raw.current_period_start === "number" ? raw.current_period_start : null;
  const end = typeof raw.current_period_end === "number" ? raw.current_period_end : null;
  return {
    currentPeriodStart: start ? new Date(start * 1000) : null,
    currentPeriodEnd: end ? new Date(end * 1000) : null,
  };
}

// ─── Journal des événements ignorés ────────────────────────────────────────

interface EventContext {
  id?: string;
  type: string;
  created?: number;
}

function logIgnoredEvent(
  event: EventContext,
  details: { subscriptionId: string | null; currentSubscriptionId?: string | null; societyId?: string | null; reason: string }
) {
  console.warn(`[stripe-webhook] Événement ${event.type} ignoré : ${details.reason}`, {
    eventId: event.id ?? null,
    eventCreated: typeof event.created === "number" ? new Date(event.created * 1000).toISOString() : null,
    subscriptionId: details.subscriptionId,
    currentSubscriptionId: details.currentSubscriptionId ?? null,
    societyId: details.societyId ?? null,
  });
}

// ─── Handlers ──────────────────────────────────────────────────────────────
//
// Règle (audit Codex A183, 16/12/2026) : un événement ne modifie l'abonnement
// d'une société que s'il porte sur l'abonnement courant enregistré
// (`stripeSubscriptionId`) ou sur un abonnement plus récent et vivant
// (`decideSubscriptionEvent`). L'état appliqué est toujours relu chez Stripe
// (`subscriptions.retrieve`) : un événement arrivé en retard ou dans le désordre
// n'impose jamais un état périmé. Un événement écarté est journalisé, réponse 200.

async function handleCheckoutCompleted(event: EventContext, session: Stripe.Checkout.Session) {
  const societyId = session.metadata?.societyId;
  const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id;
  const subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;

  if (!societyId || !customerId || !subscriptionId) {
    console.error("[stripe-webhook] checkout.session.completed missing metadata");
    return;
  }

  const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
  await applyStripeSubscription(event, societyId, subscription, customerId);
}

async function handleSubscriptionUpdate(event: EventContext, eventSubscription: Stripe.Subscription) {
  let societyId = eventSubscription.metadata?.societyId ?? null;
  if (!societyId) {
    const existing = await prisma.subscription.findFirst({
      where: { stripeSubscriptionId: eventSubscription.id },
      select: { societyId: true },
    });
    if (!existing) {
      logIgnoredEvent(event, {
        subscriptionId: eventSubscription.id,
        reason: "aucune société ne porte cet abonnement et l'abonnement n'indique pas de société",
      });
      return;
    }
    societyId = existing.societyId;
  }
  // État actuel chez Stripe, et non l'instantané porté par l'événement.
  const subscription = await getStripe().subscriptions.retrieve(eventSubscription.id);
  await applyStripeSubscription(event, societyId, subscription);
}

async function handleSubscriptionDeleted(event: EventContext, subscription: Stripe.Subscription) {
  const existing = await prisma.subscription.findFirst({
    where: { stripeSubscriptionId: subscription.id },
    select: { id: true, societyId: true },
  });
  if (!existing) {
    logIgnoredEvent(event, {
      subscriptionId: subscription.id,
      reason: "abonnement résilié qui n'est l'abonnement courant d'aucune société",
    });
    return;
  }

  // Écriture conditionnelle : l'abonnement courant n'a pas changé depuis la lecture.
  const result = await prisma.subscription.updateMany({
    where: { id: existing.id, stripeSubscriptionId: subscription.id },
    data: {
      status: "CANCELED",
      canceledAt: subscription.canceled_at ? new Date(subscription.canceled_at * 1000) : new Date(),
    },
  });
  if (result.count === 0) {
    logIgnoredEvent(event, {
      subscriptionId: subscription.id,
      societyId: existing.societyId,
      reason: "l'abonnement courant a changé pendant le traitement",
    });
    return;
  }
  await releaseReservationsAwaitingWebhook(existing.societyId);
}

async function handleInvoiceEvent(event: EventContext, invoiceObj: unknown) {
  // Ancien format (invoice.subscription) et nouveau (invoice.parent.subscription_details.subscription).
  const subscriptionId = invoiceSubscriptionId(invoiceObj);
  if (!subscriptionId) return;

  const existing = await prisma.subscription.findFirst({
    where: { stripeSubscriptionId: subscriptionId },
    select: { societyId: true },
  });
  if (!existing) {
    logIgnoredEvent(event, {
      subscriptionId,
      reason: "facture d'un abonnement qui n'est l'abonnement courant d'aucune société",
    });
    return;
  }

  // Statut relu chez Stripe : past_due après un échec, active après un paiement,
  // y compris si les événements arrivent dans le désordre.
  const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
  await applyStripeSubscription(event, existing.societyId, subscription);
}

// ─── Utilities ─────────────────────────────────────────────────────────────

async function retrieveCurrentForComparison(
  subscriptionId: string
): Promise<{ status: string; created: number } | null> {
  try {
    const current = await getStripe().subscriptions.retrieve(subscriptionId);
    return { status: current.status, created: current.created };
  } catch (err) {
    if ((err as { code?: unknown })?.code === "resource_missing") return null;
    throw err;
  }
}

async function applyStripeSubscription(
  event: EventContext,
  societyId: string,
  subscription: Stripe.Subscription,
  customerIdOverride?: string
) {
  const local = await prisma.subscription.findUnique({
    where: { societyId },
    select: { stripeSubscriptionId: true, status: true },
  });

  const incoming = { id: subscription.id, status: subscription.status, created: subscription.created };
  const current = needsCurrentSubscriptionCheck(local, incoming)
    ? await retrieveCurrentForComparison(local.stripeSubscriptionId)
    : undefined;
  const decision = decideSubscriptionEvent({ local, incoming, current });
  if (!decision.apply) {
    logIgnoredEvent(event, {
      subscriptionId: subscription.id,
      currentSubscriptionId: local?.stripeSubscriptionId ?? null,
      societyId,
      reason: decision.reason,
    });
    return;
  }

  const priceId = subscription.items.data[0]?.price?.id ?? null;
  const planId = (priceId ? planIdFromPriceId(priceId) : null)
    ?? (subscription.metadata?.planId as "STARTER" | "PRO" | "ENTERPRISE" | undefined)
    ?? null;
  const period = getItemPeriod(subscription);
  const hasTrialFromStripe = subscription.trial_end !== null && subscription.trial_end !== undefined;
  const customerId = customerIdOverride
    ?? (typeof subscription.customer === "string" ? subscription.customer : subscription.customer?.id);

  // Couverture du propriétaire AVANT l'écriture, pour détecter une anomalie après.
  const coverageBefore = await ownerScopeOrNull(societyId);

  const data = {
    ...(customerId ? { stripeCustomerId: customerId } : {}),
    stripeSubscriptionId: subscription.id,
    stripePriceId: priceId,
    planId: planId ?? "STARTER",
    status: mapStripeSubscriptionStatus(subscription.status),
    trialStart: subscription.trial_start ? new Date(subscription.trial_start * 1000) : null,
    trialEnd: subscription.trial_end ? new Date(subscription.trial_end * 1000) : null,
    currentPeriodStart: period.currentPeriodStart,
    currentPeriodEnd: period.currentPeriodEnd,
    // Fin de période si seule `cancel_at_period_end` est posée (rattachement « Autoriser dès résiliation »).
    cancelAt: subscription.cancel_at
      ? new Date(subscription.cancel_at * 1000)
      : subscription.cancel_at_period_end ? period.currentPeriodEnd : null,
    canceledAt: subscription.canceled_at ? new Date(subscription.canceled_at * 1000) : null,
  } as const;

  if (!local) {
    await prisma.subscription.create({
      data: { societyId, ...data, trialUsed: hasTrialFromStripe },
    });
    await releaseReservationsAwaitingWebhook(societyId);
    await alertOwnerBillingAnomalies(event, societyId, subscription.id, coverageBefore);
    return;
  }

  // Écriture conditionnelle : si un autre événement a changé l'abonnement courant
  // entre la lecture et l'écriture, rien n'est écrit et Stripe renverra l'événement (500).
  const result = await prisma.subscription.updateMany({
    where: { societyId, stripeSubscriptionId: local.stripeSubscriptionId },
    data: {
      ...data,
      // trialUsed ne peut que passer à true, jamais revenir à false
      ...(hasTrialFromStripe ? { trialUsed: true } : {}),
    },
  });
  if (result.count !== 1) throw new StripeSubscriptionConflictError(societyId);
  await releaseReservationsAwaitingWebhook(societyId);
  await alertOwnerBillingAnomalies(event, societyId, subscription.id, coverageBefore);
}

/**
 * État Stripe écrit en base : la réservation « changement en cours » qu'un changement de
 * formule a laissée au webhook (Stripe modifié, base pas encore à jour, relecture R14
 * point 2) est retirée. Celle d'un changement encore en cours n'est pas touchée.
 */
async function releaseReservationsAwaitingWebhook(societyId: string): Promise<void> {
  try {
    const society = await prisma.society.findUnique({ where: { id: societyId }, select: { ownerId: true } });
    await releaseBillingChangesAwaitingWebhook(prisma, billingOwnerKey(societyId, society?.ownerId), societyId);
  } catch (error) {
    console.error("[webhook stripe] réservation en attente non retirée (elle expirera seule)", error);
  }
}

async function ownerScopeOrNull(societyId: string): Promise<OwnerScope | null> {
  try {
    return await loadOwnerScopeForSociety(societyId);
  } catch {
    return null;
  }
}

/** Contrats ouverts du propriétaire (même impayés) : un abonnement hérité qui redevient payé n'en ajoute pas. */
function contractCount(scope: OwnerScope | null): number {
  return scope?.societies.filter((s) => hasContractInProgress(s.subscription)).length ?? 0;
}

/** Formule de l'abonnement en cours porté par `societyId` (null : pas d'abonnement en cours). */
function livePlanOf(scope: OwnerScope | null, societyId: string): PlanId | null {
  const sub = scope?.societies.find((s) => s.id === societyId)?.subscription;
  return sub && isLivePaidSubscription(sub) && sub.planId in PLAN_RANK ? (sub.planId as PlanId) : null;
}

/**
 * Anomalies du modèle « un abonnement par propriétaire » arrivées par Stripe (portail
 * de facturation, tableau de bord Stripe) : l'état Stripe est TOUJOURS appliqué (il fait
 * foi pour la facturation), puis l'anomalie est signalée au support seul (Sentry via
 * `reportError`, identifiants compris ; décision « Support seul » du 17/12/2026, rien dans
 * le journal d'audit de la société), sans jamais faire échouer le webhook (relecture R12,
 * point 3) :
 * - un second abonnement en cours apparaît pour le même propriétaire ;
 * - un changement de formule fait perdre la couverture à des sociétés alors qu'un
 *   abonnement reste en cours (rétrogradation hors quota, refusée dans l'application) ;
 * - la résiliation programmée d'un contrat est annulée alors qu'un autre contrat du
 *   propriétaire est en cours (rattachement « Autoriser dès résiliation », 17/12/2026).
 * Aucune notification interne aux administrateurs de la plateforme : il n'existe pas de
 * type de notification adapté (en ajouter un demanderait une migration).
 */
async function alertOwnerBillingAnomalies(
  event: EventContext,
  societyId: string,
  stripeSubscriptionId: string,
  beforeScope: OwnerScope | null
): Promise<void> {
  try {
    const scope = await loadOwnerScopeForSociety(societyId);
    if (!scope) return;
    const after = scope.coverage;
    const anomalies: string[] = [];
    // Second abonnement : un contrat de PLUS pour le propriétaire (relecture R13 — un
    // abonnement hérité impayé qui redevient payé ne compte pas).
    const contractsAfter = contractCount(scope);
    if (contractsAfter > 1 && contractsAfter > contractCount(beforeScope)) {
      anomalies.push(`second abonnement en cours pour le même propriétaire (${contractsAfter} abonnements)`);
    }
    // Résiliation annulée (décision « Autoriser dès résiliation » du 17/12/2026) : la
    // société avait été rattachée, ou gardée, parce que la résiliation de son contrat
    // était programmée ; si elle est annulée alors qu'un autre contrat du propriétaire est
    // en cours, deux abonnements seront facturés. Comportement prudent : l'état Stripe
    // est appliqué tel quel (aucune résiliation forcée ni coupure d'accès : quotas
    // additionnés comme le cas hérité), et l'anomalie est signalée pour régularisation.
    const subBefore = beforeScope?.societies.find((s) => s.id === societyId)?.subscription ?? null;
    const subAfter = scope.societies.find((s) => s.id === societyId)?.subscription ?? null;
    if (
      contractsAfter > 1 &&
      subBefore && hasContractInProgress(subBefore) && isCancellationScheduled(subBefore) &&
      subAfter && hasContractInProgress(subAfter) && !subAfter.cancelAt
    ) {
      anomalies.push("résiliation annulée alors qu'un autre abonnement du même propriétaire est en cours : deux abonnements facturés");
    }
    // Changement hors quota : seulement une BAISSE de formule de cet abonnement, resté en
    // cours (pas une résiliation ni un impayé, relecture R13).
    const planBefore = livePlanOf(beforeScope, societyId);
    const planAfter = livePlanOf(scope, societyId);
    const downgraded = planBefore !== null && planAfter !== null && PLAN_RANK[planAfter] < PLAN_RANK[planBefore];
    const losing = beforeScope && downgraded ? societiesLosingCoverage(beforeScope.coverage, after) : [];
    if (losing.length > 0) {
      anomalies.push(`changement de formule hors quota : ${losing.length} société(s) ne sont plus couvertes (${losing.map((l) => l.societyId).join(", ")})`);
    }
    if (anomalies.length === 0) return;
    // Décision « Support seul » du 17/12/2026 : signalement au support (Sentry, avec les
    // identifiants) uniquement — rien dans le journal d'audit visible des administrateurs
    // de la société (texte interne, identifiants d'autres sociétés du propriétaire).
    const message = `Abonnement Stripe hors règle « un abonnement par propriétaire » : ${anomalies.join(" ; ")}. État Stripe appliqué ; à régulariser avec le client.`;
    reportError("[stripe-webhook] anomalie d'abonnement", new Error(message), {
      eventId: event.id,
      eventType: event.type,
      societyId,
      ownerId: scope.ownerId,
      stripeSubscriptionId,
      planId: after.planId,
      quota: after.quota,
    });
  } catch (error) {
    console.error("[stripe-webhook] contrôle des anomalies d'abonnement", error);
  }
}

