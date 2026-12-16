"use server";

import { isDemoSociety } from "@/lib/demo-society";
import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createCheckoutSession, createCustomerPortalSession, getStripe, PLANS, PRICE_IDS, planIdFromPriceId } from "@/lib/stripe";
import { isSocietyBillingExempt } from "@/lib/plan-limits";

const PLAN_RANK: Record<string, number> = { STARTER: 0, PRO: 1, ENTERPRISE: 2 };

async function checkDowngradeAllowed(
  societyId: string,
  targetPlanId: PlanId,
  currentPlanId: PlanId
): Promise<{ allowed: boolean; message?: string }> {
  if ((PLAN_RANK[targetPlanId] ?? 0) >= (PLAN_RANK[currentPlanId] ?? 0)) {
    return { allowed: true }; // upgrade ou même plan : toujours autorisé
  }

  const targetLimits = PLANS[targetPlanId];

  // Vérifier les utilisateurs
  if (targetLimits.maxUsers !== -1) {
    const userCount = await prisma.userSociety.count({ where: { societyId } });
    if (userCount > targetLimits.maxUsers) {
      return {
        allowed: false,
        message: `Impossible de passer au plan ${targetLimits.name} : vous avez ${userCount} utilisateurs (limite : ${targetLimits.maxUsers}). Supprimez des utilisateurs avant de rétrograder.`,
      };
    }
  }

  // Vérifier les lots
  if (targetLimits.maxLots !== -1) {
    const lotCount = await prisma.lot.count({ where: { building: { societyId } } });
    if (lotCount > targetLimits.maxLots) {
      return {
        allowed: false,
        message: `Impossible de passer au plan ${targetLimits.name} : vous avez ${lotCount} lots (limite : ${targetLimits.maxLots}). Archivez des lots avant de rétrograder.`,
      };
    }
  }

  return { allowed: true };
}
import type { ActionResult } from "@/actions/society";
import type { PlanId } from "@/lib/stripe";
import { checkCoveredByOwnerSubscription } from "@/lib/plan-limits";
import { env } from "@/lib/env";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { invalidateApiAccessCache } from "@/lib/public-api/access-cache";

// ─── Synchroniser depuis Stripe si desync detectee ────────────────────────

interface SyncedSubscriptionState {
  planId: PlanId;
  status: string;
  currentPeriodEnd: Date | null;
  trialEnd: Date | null;
  cancelAt: Date | null;
  /** false si Stripe n'a pas pu être lu : les valeurs sont alors celles de la base (A185). */
  synced: boolean;
}

async function syncFromStripeIfNeeded(subscription: {
  id: string;
  societyId: string;
  stripeSubscriptionId: string | null;
  planId: string;
  status: string;
  stripePriceId: string | null;
  currentPeriodEnd: Date | null;
  trialEnd: Date | null;
  cancelAt: Date | null;
}): Promise<SyncedSubscriptionState> {
  // Valeurs enregistrées en base : rendues telles quelles quand Stripe n'est pas lu
  // (jamais de date de résiliation ou de fin de période mise à null faute de réponse).
  const stored = (synced: boolean): SyncedSubscriptionState => ({
    planId: (subscription.planId ?? "STARTER") as PlanId,
    status: subscription.status,
    currentPeriodEnd: subscription.currentPeriodEnd,
    trialEnd: subscription.trialEnd,
    cancelAt: subscription.cancelAt,
    synced,
  });

  // Pas de souscription Stripe → rien à sync
  if (!subscription.stripeSubscriptionId) {
    return stored(false);
  }

  try {
    const stripeSub = await getStripe().subscriptions.retrieve(subscription.stripeSubscriptionId);
    const priceId = stripeSub.items.data[0]?.price?.id ?? null;
    // Essayer de résoudre via price ID, sinon via metadata Stripe
    const resolvedPlanId = (priceId ? planIdFromPriceId(priceId) : null)
      ?? (stripeSub.metadata?.planId as PlanId | undefined)
      ?? null;

    const statusMap: Record<string, string> = {
      trialing: "TRIALING",
      active: "ACTIVE",
      past_due: "PAST_DUE",
      canceled: "CANCELED",
      unpaid: "UNPAID",
      incomplete: "INCOMPLETE",
      incomplete_expired: "CANCELED",
      paused: "CANCELED",
    };
    const mappedStatus = statusMap[stripeSub.status] ?? "INCOMPLETE";

    // Extraire currentPeriodEnd depuis les items (Stripe v22+)
    const item = stripeSub.items?.data?.[0];
    const rawItem = item as unknown as Record<string, unknown>;
    const periodEnd = typeof rawItem?.current_period_end === "number"
      ? new Date(rawItem.current_period_end * 1000)
      : null;

    const needsUpdate =
      (resolvedPlanId && resolvedPlanId !== subscription.planId) ||
      mappedStatus !== subscription.status ||
      (priceId && priceId !== subscription.stripePriceId);

    if (needsUpdate) {
      await prisma.subscription.update({
        where: { id: subscription.id },
        data: {
          planId: (resolvedPlanId ?? subscription.planId) as "STARTER" | "PRO" | "ENTERPRISE",
          status: mappedStatus as "TRIALING" | "ACTIVE" | "PAST_DUE" | "CANCELED" | "UNPAID" | "INCOMPLETE",
          stripePriceId: priceId,
          currentPeriodEnd: periodEnd,
          trialEnd: stripeSub.trial_end ? new Date(stripeSub.trial_end * 1000) : null,
          cancelAt: stripeSub.cancel_at ? new Date(stripeSub.cancel_at * 1000) : null,
        },
      });
      await invalidateApiAccessCache(); // contrôle d'offre de l'API publique
    }

    return {
      planId: (resolvedPlanId ?? subscription.planId) as PlanId,
      status: mappedStatus,
      currentPeriodEnd: periodEnd,
      trialEnd: stripeSub.trial_end ? new Date(stripeSub.trial_end * 1000) : null,
      cancelAt: stripeSub.cancel_at ? new Date(stripeSub.cancel_at * 1000) : null,
      synced: true,
    };
  } catch (error) {
    console.error("[syncFromStripeIfNeeded]", error);
    // En cas d'erreur Stripe, retourner les données enregistrées en base (A185)
    return stored(false);
  }
}

// ─── Recuperer l'abonnement actuel ─────────────────────────────────────────

export async function getSubscription(
  societyId: string
): Promise<ActionResult<{
  planId: string;
  status: string;
  trialEnd: string | null;
  currentPeriodEnd: string | null;
  cancelAt: string | null;
  features: readonly string[];
  limits: { maxLots: number; maxSocieties: number; maxUsers: number };
  hasStripeCustomer: boolean;
  usage: { users: number; lots: number };
  isExempt: boolean;
}>> {
  try {
    await requireSocietyActionContext(societyId, "LECTURE");

    const exempt = await isSocietyBillingExempt(societyId);

    const subscription = await prisma.subscription.findUnique({
      where: { societyId },
    });

    // Si une souscription Stripe existe, vérifier la sync
    let planId: PlanId = (subscription?.planId ?? "STARTER") as PlanId;
    let status: string = subscription?.status ?? "TRIALING";
    let currentPeriodEnd = subscription?.currentPeriodEnd ?? null;
    let trialEnd = subscription?.trialEnd ?? null;
    let cancelAt = subscription?.cancelAt ?? null;

    if (subscription?.stripeSubscriptionId) {
      const synced = await syncFromStripeIfNeeded({
        id: subscription.id,
        societyId: subscription.societyId,
        stripeSubscriptionId: subscription.stripeSubscriptionId,
        planId: subscription.planId,
        status: subscription.status,
        stripePriceId: subscription.stripePriceId,
        currentPeriodEnd: subscription.currentPeriodEnd,
        trialEnd: subscription.trialEnd,
        cancelAt: subscription.cancelAt,
      });
      planId = synced.planId;
      status = synced.status;
      if (synced.currentPeriodEnd) currentPeriodEnd = synced.currentPeriodEnd;
      if (synced.trialEnd) trialEnd = synced.trialEnd;
      cancelAt = synced.cancelAt;
    }

    const plan = PLANS[planId];

    const [userCount, lotCount] = await Promise.all([
      prisma.userSociety.count({ where: { societyId } }),
      prisma.lot.count({ where: { building: { societyId } } }),
    ]);

    return {
      success: true,
      data: {
        planId,
        status: exempt ? "EXEMPT" : status,
        trialEnd: trialEnd?.toISOString() ?? null,
        currentPeriodEnd: currentPeriodEnd?.toISOString() ?? null,
        cancelAt: cancelAt?.toISOString() ?? null,
        features: plan.features,
        limits: {
          maxLots: plan.maxLots,
          maxSocieties: plan.maxSocieties,
          maxUsers: plan.maxUsers,
        },
        hasStripeCustomer: !!subscription?.stripeCustomerId,
        usage: { users: userCount, lots: lotCount },
        isExempt: exempt,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getSubscription]", error);
    return { success: false, error: "Erreur lors de la recuperation" };
  }
}

const DEMO_SUBSCRIPTION_REFUSED =
  "La société de démonstration ne se souscrit pas : choisissez votre société réelle pour gérer l'abonnement.";

// ─── Creer une session de checkout ─────────────────────────────────────────

export async function createCheckout(
  societyId: string,
  planId: PlanId,
  billingPeriod: "monthly" | "yearly"
): Promise<ActionResult<{ url: string }>> {
  try {
    // Souscrire ou changer d'offre engage la société : réservé aux administrateurs.
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    if (await isSocietyBillingExempt(societyId)) {
      return { success: false, error: "Cette société fait partie du groupe mandataire et n'est pas soumise à la facturation du site." };
    }
    if (await isDemoSociety(societyId)) {
      return { success: false, error: DEMO_SUBSCRIPTION_REFUSED };
    }

    const priceId = PRICE_IDS[planId]?.[billingPeriod];
    if (!priceId || priceId.trim() === "") {
      return { success: false, error: `L'offre ${planId} (${billingPeriod}) n'est pas encore configurée. Contactez le support.` };
    }

    // Vérifier si cette société a déjà bénéficié d'un trial — si oui, pas de nouveau trial
    const existingSub = await prisma.subscription.findUnique({ where: { societyId } });

    // Garde-fou anti-doublon : refuser si la société est déjà couverte par un
    // autre abonnement ACTIVE souscrit par un admin (même user OU autre admin).
    // Évite que deux admins de la même société paient en parallèle.
    if (!existingSub?.stripeSubscriptionId) {
      const coverage = await checkCoveredByOwnerSubscription(societyId);
      if (coverage.covered && !coverage.overLimit) {
        return {
          success: false,
          error: `Cette société est déjà couverte par un abonnement ${coverage.planName ?? "actif"}. Aucun nouvel abonnement n'est nécessaire — utilisez le portail Stripe de l'abonnement existant pour gérer votre plan.`,
        };
      }
    }

    const trialDays = existingSub?.trialUsed ? 0 : 14;

    const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
    const url = await createCheckoutSession({
      societyId,
      userId: context.userId,
      priceId,
      planId,
      successUrl: `${baseUrl}/compte/abonnement?success=true`,
      cancelUrl: `${baseUrl}/compte/abonnement?canceled=true`,
      trialDays,
      stripeCustomerId: existingSub?.stripeCustomerId ?? null,
    });

    return { success: true, data: { url } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createCheckout]", error);
    return { success: false, error: "Erreur lors de la creation du checkout" };
  }
}

// ─── Changer de plan (upgrade ou downgrade avec prorata) ───────────────────

export async function changeSubscriptionPlan(
  societyId: string,
  planId: PlanId,
  billingPeriod: "monthly" | "yearly"
): Promise<ActionResult<{ url?: string; updated?: boolean }>> {
  try {
    // Souscrire ou changer d'offre engage la société : réservé aux administrateurs.
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    if (await isSocietyBillingExempt(societyId)) {
      return { success: false, error: "Cette société fait partie du groupe mandataire et n'est pas soumise à la facturation du site." };
    }
    if (await isDemoSociety(societyId)) {
      return { success: false, error: DEMO_SUBSCRIPTION_REFUSED };
    }

    const priceId = PRICE_IDS[planId]?.[billingPeriod];
    if (!priceId || priceId.trim() === "") {
      return { success: false, error: `L'offre ${planId} (${billingPeriod}) n'est pas encore configurée. Contactez le support.` };
    }

    const existingSub = await prisma.subscription.findUnique({ where: { societyId } });

    // Pas d'abonnement Stripe actif → Checkout (première souscription)
    if (!existingSub?.stripeSubscriptionId) {
      // Garde-fou anti-doublon (idem createCheckout).
      const coverage = await checkCoveredByOwnerSubscription(societyId);
      if (coverage.covered && !coverage.overLimit) {
        return {
          success: false,
          error: `Cette société est déjà couverte par un abonnement ${coverage.planName ?? "actif"}. Aucun nouvel abonnement n'est nécessaire — utilisez le portail Stripe de l'abonnement existant pour gérer votre plan.`,
        };
      }
      const trialDays = existingSub?.trialUsed ? 0 : 14;
      const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
      const url = await createCheckoutSession({
        societyId,
        userId: context.userId,
        priceId,
        planId,
        successUrl: `${baseUrl}/compte/abonnement?success=true`,
        cancelUrl: `${baseUrl}/compte/abonnement?canceled=true`,
        trialDays,
        stripeCustomerId: existingSub?.stripeCustomerId ?? null,
      });
      return { success: true, data: { url } };
    }

    // Abonnement Stripe existant → mise à jour directe avec prorata
    const stripeSub = await getStripe().subscriptions.retrieve(existingSub.stripeSubscriptionId);
    const currentItem = stripeSub.items.data[0];

    if (!currentItem) {
      return { success: false, error: "Abonnement Stripe invalide. Contactez le support." };
    }

    if (currentItem.price.id === priceId) {
      return { success: false, error: "Vous êtes déjà sur ce plan avec cette fréquence de facturation." };
    }

    // Vérifier que le downgrade est possible (usage actuel ≤ limites du plan cible)
    const downgradeCheck = await checkDowngradeAllowed(societyId, planId, existingSub.planId as PlanId);
    if (!downgradeCheck.allowed) {
      return { success: false, error: downgradeCheck.message };
    }

    // always_invoice : Stripe émet immédiatement une facture proratisée
    // → upgrade : tente de débiter la différence immédiatement (peut nécessiter 3DS)
    // → downgrade : émet un avoir créditeur appliqué à la prochaine facture (pas de débit)
    //
    // Upgrade : payment_behavior "pending_if_incomplete" — le nouveau prix
    // n'est appliqué qu'une fois la facture de prorata payée. Sans cela, un
    // paiement en échec laissait l'abonnement sur l'offre supérieure.
    // Stripe n'accepte pas `metadata` avec une mise à jour en attente : la
    // métadonnée planId est posée après confirmation du paiement.
    const isUpgrade = (PLAN_RANK[planId] ?? 0) > (PLAN_RANK[existingSub.planId] ?? 0);
    if (isUpgrade) {
      await getStripe().subscriptions.update(existingSub.stripeSubscriptionId, {
        items: [{ id: currentItem.id, price: priceId }],
        proration_behavior: "always_invoice",
        payment_behavior: "pending_if_incomplete",
      });
    } else {
      await getStripe().subscriptions.update(existingSub.stripeSubscriptionId, {
        items: [{ id: currentItem.id, price: priceId }],
        proration_behavior: "always_invoice",
        metadata: { societyId, planId },
      });
    }

    // Vérifier le statut de la facture de prorata pour détecter un besoin d'authentification 3DS
    const updatedSub = await getStripe().subscriptions.retrieve(existingSub.stripeSubscriptionId, {
      expand: ["latest_invoice.payment_intent"],
    });

    type InvoiceWithPI = {
      id: string;
      status: string | null;
      amount_due: number;
      hosted_invoice_url: string | null;
      payment_intent: {
        status: string;
        next_action?: { redirect_to_url?: { url?: string } } | null;
      } | null;
    };
    const latestInvoice = updatedSub.latest_invoice as InvoiceWithPI | null;
    const pi = latestInvoice?.payment_intent;

    // Si la facture nécessite une authentification (3DS / SCA) → rediriger vers Stripe
    if (pi && (pi.status === "requires_action" || pi.status === "requires_payment_method")) {
      const paymentUrl = pi.next_action?.redirect_to_url?.url ?? latestInvoice?.hosted_invoice_url ?? null;
      if (paymentUrl) {
        return { success: true, data: { url: paymentUrl } };
      }
      return { success: false, error: "Une authentification bancaire est requise. Accédez à votre portail de facturation pour finaliser." };
    }

    // Mise à jour toujours en attente (paiement non abouti) : l'offre n'a pas changé.
    if ((updatedSub as { pending_update?: unknown }).pending_update) {
      if (latestInvoice?.hosted_invoice_url) {
        return { success: true, data: { url: latestInvoice.hosted_invoice_url } };
      }
      return { success: false, error: "Le paiement du changement d'offre n'a pas abouti. L'offre actuelle est conservée." };
    }

    if (isUpgrade) {
      await getStripe().subscriptions.update(existingSub.stripeSubscriptionId, {
        metadata: { societyId, planId },
      });
    }

    // Paiement réussi (ou downgrade sans débit) → mettre à jour la DB
    const updatedPriceId = updatedSub.items.data[0]?.price?.id ?? null;
    const resolvedPlanId = (updatedPriceId ? planIdFromPriceId(updatedPriceId) : null) ?? planId;

    const statusMap: Record<string, string> = {
      trialing: "TRIALING", active: "ACTIVE", past_due: "PAST_DUE",
      canceled: "CANCELED", unpaid: "UNPAID", incomplete: "INCOMPLETE",
      incomplete_expired: "CANCELED", paused: "CANCELED",
    };
    const newStatus = statusMap[updatedSub.status] ?? "ACTIVE";

    const item = updatedSub.items?.data?.[0];
    const rawItem = item as unknown as Record<string, unknown>;
    const periodEnd = typeof rawItem?.current_period_end === "number"
      ? new Date(rawItem.current_period_end * 1000) : null;

    await prisma.subscription.update({
      where: { societyId },
      data: {
        planId: resolvedPlanId as "STARTER" | "PRO" | "ENTERPRISE",
        stripePriceId: updatedPriceId,
        status: newStatus as "TRIALING" | "ACTIVE" | "PAST_DUE" | "CANCELED" | "UNPAID" | "INCOMPLETE",
        currentPeriodEnd: periodEnd,
      },
    });
    await invalidateApiAccessCache(); // contrôle d'offre de l'API publique

    return { success: true, data: { updated: true } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[changeSubscriptionPlan]", error);
    return { success: false, error: "Erreur lors du changement de plan" };
  }
}

// ─── Forcer la synchronisation depuis Stripe ──────────────────────────────

export async function forceSyncSubscription(
  societyId: string
): Promise<ActionResult<{ status: string; planId: string }>> {
  try {
    await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const subscription = await prisma.subscription.findUnique({ where: { societyId } });
    if (!subscription) return { success: false, error: "Aucun abonnement trouvé" };
    if (!subscription.stripeSubscriptionId) {
      return { success: false, error: "Pas d'abonnement Stripe à synchroniser" };
    }

    const stripeSub = await getStripe().subscriptions.retrieve(subscription.stripeSubscriptionId);
    const priceId = stripeSub.items.data[0]?.price?.id ?? null;
    const resolvedPlanId = (priceId ? planIdFromPriceId(priceId) : null) ?? subscription.planId;
    const statusMap: Record<string, string> = {
      trialing: "TRIALING", active: "ACTIVE", past_due: "PAST_DUE",
      canceled: "CANCELED", unpaid: "UNPAID", incomplete: "INCOMPLETE",
      incomplete_expired: "CANCELED", paused: "CANCELED",
    };
    const newStatus = statusMap[stripeSub.status] ?? "INCOMPLETE";
    const item = stripeSub.items?.data?.[0];
    const rawItem = item as unknown as Record<string, unknown>;
    const periodEnd = typeof rawItem?.current_period_end === "number"
      ? new Date(rawItem.current_period_end * 1000) : null;

    await prisma.subscription.update({
      where: { id: subscription.id },
      data: {
        planId: resolvedPlanId as "STARTER" | "PRO" | "ENTERPRISE",
        status: newStatus as "TRIALING" | "ACTIVE" | "PAST_DUE" | "CANCELED" | "UNPAID" | "INCOMPLETE",
        stripePriceId: priceId,
        stripeCustomerId: typeof stripeSub.customer === "string" ? stripeSub.customer : subscription.stripeCustomerId,
        currentPeriodEnd: periodEnd,
        trialEnd: stripeSub.trial_end ? new Date(stripeSub.trial_end * 1000) : null,
        cancelAt: stripeSub.cancel_at ? new Date(stripeSub.cancel_at * 1000) : null,
        ...(stripeSub.trial_end ? { trialUsed: true } : {}),
      },
    });
    await invalidateApiAccessCache(); // contrôle d'offre de l'API publique

    return { success: true, data: { status: newStatus, planId: resolvedPlanId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[forceSyncSubscription]", error);
    return { success: false, error: "Erreur lors de la synchronisation Stripe" };
  }
}

// ─── Ouvrir le portail client Stripe ───────────────────────────────────────

export async function openBillingPortal(
  societyId: string
): Promise<ActionResult<{ url: string }>> {
  try {
    await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const subscription = await prisma.subscription.findUnique({
      where: { societyId },
    });

    if (!subscription?.stripeCustomerId) {
      return { success: false, error: "Aucun abonnement actif" };
    }

    const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
    const url = await createCustomerPortalSession({
      customerId: subscription.stripeCustomerId,
      returnUrl: `${baseUrl}/compte/abonnement`,
    });

    return { success: true, data: { url } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[openBillingPortal]", error);
    return { success: false, error: "Erreur lors de l'ouverture du portail" };
  }
}

// ─── Synchroniser tous les abonnements admin ──────────────────────────────

export async function syncAllAdminSubscriptions(): Promise<ActionResult<{ synced: number; failed: number }>> {
  try {
    const context = await requireAuthenticatedActionContext();

    // Trouver toutes les sociétés où l'utilisateur est admin
    const memberships = await prisma.userSociety.findMany({
      where: {
        userId: context.userId,
        role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] },
      },
      select: { societyId: true },
    });

    const societyIds = memberships.map((m) => m.societyId);
    if (societyIds.length === 0) return { success: true, data: { synced: 0, failed: 0 } };

    const allSubscriptions = await prisma.subscription.findMany({
      where: { societyId: { in: societyIds } },
    });

    let synced = 0;
    // Abonnements que Stripe n'a pas permis de vérifier (A185) : jamais comptés comme synchronisés.
    let failed = 0;

    // 1. Sync des abonnements déjà liés à Stripe
    for (const subscription of allSubscriptions) {
      if (!subscription.stripeSubscriptionId) continue;
      try {
        const result = await syncFromStripeIfNeeded({
          id: subscription.id,
          societyId: subscription.societyId,
          stripeSubscriptionId: subscription.stripeSubscriptionId,
          planId: subscription.planId,
          status: subscription.status,
          stripePriceId: subscription.stripePriceId,
          currentPeriodEnd: subscription.currentPeriodEnd,
          trialEnd: subscription.trialEnd,
          cancelAt: subscription.cancelAt,
        });
        if (result.synced) synced++;
        else failed++;
      } catch {
        // Continuer même si une société échoue
        failed++;
      }
    }

    // 2. Récupérer le lien Stripe manquant pour les sociétés sans stripeSubscriptionId
    //    (webhook non reçu ou clé webhook non configurée)
    const unlinked = allSubscriptions
      .filter((s) => !s.stripeSubscriptionId)
      .map((s) => s.societyId);

    for (const societyId of unlinked) {
      try {
        const result = await getStripe().subscriptions.search({
          query: `metadata['societyId']:'${societyId}'`,
          limit: 1,
          expand: ["data.customer"],
        });
        const stripeSub = result.data[0];
        if (!stripeSub) continue;

        const priceId = stripeSub.items.data[0]?.price?.id ?? null;
        const planId = (priceId ? planIdFromPriceId(priceId) : null)
          ?? (stripeSub.metadata?.planId as PlanId | undefined)
          ?? "STARTER";

        const statusMap: Record<string, string> = {
          trialing: "TRIALING", active: "ACTIVE", past_due: "PAST_DUE",
          canceled: "CANCELED", unpaid: "UNPAID", incomplete: "INCOMPLETE",
          incomplete_expired: "CANCELED", paused: "CANCELED",
        };
        const newStatus = statusMap[stripeSub.status] ?? "INCOMPLETE";
        const customerId = typeof stripeSub.customer === "string"
          ? stripeSub.customer
          : (stripeSub.customer as { id: string } | null)?.id ?? null;

        const item = stripeSub.items?.data?.[0];
        const rawItem = item as unknown as Record<string, unknown>;
        const periodEnd = typeof rawItem?.current_period_end === "number"
          ? new Date(rawItem.current_period_end * 1000) : null;

        await prisma.subscription.updateMany({
          where: { societyId, stripeSubscriptionId: null },
          data: {
            stripeSubscriptionId: stripeSub.id,
            ...(customerId ? { stripeCustomerId: customerId } : {}),
            stripePriceId: priceId,
            planId: planId as "STARTER" | "PRO" | "ENTERPRISE",
            status: newStatus as "TRIALING" | "ACTIVE" | "PAST_DUE" | "CANCELED" | "UNPAID" | "INCOMPLETE",
            currentPeriodEnd: periodEnd,
            trialEnd: stripeSub.trial_end ? new Date(stripeSub.trial_end * 1000) : undefined,
            ...(stripeSub.trial_end ? { trialUsed: true } : {}),
          },
        });
        await invalidateApiAccessCache(); // contrôle d'offre de l'API publique
        synced++;
      } catch (error) {
        // Stripe non configuré ou indisponible : la société n'est pas synchronisée
        console.error("[syncAllAdminSubscriptions]", societyId, error);
        failed++;
      }
    }

    return { success: true, data: { synced, failed } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    console.error("[syncAllAdminSubscriptions]", error);
    return { success: false, error: "Erreur lors de la synchronisation" };
  }
}

// ─── Annuler l'abonnement ──────────────────────────────────────────────────

export async function cancelCurrentSubscription(
  societyId: string
): Promise<ActionResult> {
  try {
    await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const subscription = await prisma.subscription.findUnique({
      where: { societyId },
    });

    if (!subscription?.stripeSubscriptionId) {
      return { success: false, error: "Aucun abonnement actif" };
    }

    await getStripe().subscriptions.update(subscription.stripeSubscriptionId, {
      cancel_at_period_end: true,
    });

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[cancelSubscription]", error);
    return { success: false, error: "Erreur lors de l'annulation" };
  }
}
