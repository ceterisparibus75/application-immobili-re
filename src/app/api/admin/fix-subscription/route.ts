import { stripeSubscriptionState } from "@/lib/stripe-subscription-state";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getStripe, planIdFromPriceId } from "@/lib/stripe";
import { verifyCronSecret } from "@/lib/cron-auth";
import { invalidateApiAccessCache } from "@/lib/public-api/access-cache";

export async function POST(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const results: Record<string, unknown> = {};

  try {
    // 1. Lister les souscriptions Stripe récentes (dernières 100)
    const stripeSubscriptions = await getStripe().subscriptions.list({
      limit: 100,
      status: "all",
      expand: ["data.customer"],
    });

    results["stripe_subscriptions_found"] = stripeSubscriptions.data.length;

    for (const stripeSub of stripeSubscriptions.data) {
      const societyId = stripeSub.metadata?.societyId;
      if (!societyId) {
        // Chercher via le checkout session
        const sessions = await getStripe().checkout.sessions.list({
          subscription: stripeSub.id,
          limit: 1,
        });
        const session = sessions.data[0];
        const sid = session?.metadata?.societyId;

        if (!sid) {
          results[`stripe_${stripeSub.id}`] = {
            action: "skip",
            reason: "no societyId in metadata",
            customerEmail: typeof stripeSub.customer === "object" ? (stripeSub.customer as { email?: string }).email : null,
          };
          continue;
        }

        // Traiter avec le societyId trouvé via la session
        await syncSubscription(sid, stripeSub, results);
        continue;
      }

      await syncSubscription(societyId, stripeSub, results);
    }

    // 2. Afficher l'état final des subscriptions en BDD
    const dbSubs = await prisma.subscription.findMany({
      select: {
        societyId: true,
        planId: true,
        status: true,
        stripeCustomerId: true,
        stripeSubscriptionId: true,
      },
    });
    results["db_subscriptions"] = dbSubs;

  } catch (err) {
    results["error"] = String(err);
  }

  return NextResponse.json(results);
}

async function syncSubscription(
  societyId: string,
  stripeSub: { id: string; status: string; customer: string | { id: string }; items: { data: Array<{ price?: { id: string }; current_period_end?: number }> }; metadata: Record<string, string>; trial_start: number | null; trial_end: number | null; cancel_at: number | null; cancel_at_period_end?: boolean | null; canceled_at: number | null },
  results: Record<string, unknown>
) {
  const customerId = typeof stripeSub.customer === "string" ? stripeSub.customer : stripeSub.customer.id;
  const priceId = stripeSub.items.data[0]?.price?.id ?? null;
  const resolvedPlanId = (priceId ? planIdFromPriceId(priceId) : null)
    ?? (stripeSub.metadata?.planId as string | undefined)
    ?? null;

  // Vérifier qu'une subscription existe en BDD pour cette société
  const existing = await prisma.subscription.findUnique({ where: { societyId } });
  if (!existing) {
    results[`society_${societyId}`] = { action: "skip", reason: "no subscription record in DB" };
    return;
  }

  // Traduction commune de l'état Stripe (relecture R15, M2) : statut, formule (prix, puis
  // métadonnée, puis fiche), période, essai et résiliation programmée.
  const state = stripeSubscriptionState(stripeSub as Parameters<typeof stripeSubscriptionState>[0], existing.planId);
  const mappedStatus = state.status;

  await prisma.subscription.update({
    where: { societyId },
    data: {
      stripeCustomerId: customerId,
      stripeSubscriptionId: stripeSub.id,
      stripePriceId: state.stripePriceId,
      planId: state.planId,
      status: state.status,
      // Fin de période absente de la réponse Stripe : la valeur connue est gardée (relecture R17).
      currentPeriodEnd: state.currentPeriodEnd ?? existing.currentPeriodEnd,
      trialStart: stripeSub.trial_start ? new Date(stripeSub.trial_start * 1000) : existing.trialStart,
      trialEnd: state.trialEnd ?? existing.trialEnd,
      cancelAt: state.cancelAt,
      canceledAt: stripeSub.canceled_at ? new Date(stripeSub.canceled_at * 1000) : null,
    },
  });
  await invalidateApiAccessCache(); // contrôle d'offre de l'API publique

  results[`society_${societyId}`] = {
    action: "synced",
    stripeSubId: stripeSub.id,
    customerId,
    priceId,
    resolvedPlanId,
    planIdFromPriceResult: priceId ? planIdFromPriceId(priceId) : "no_price",
    metadataPlanId: stripeSub.metadata?.planId ?? "none",
    stripeStatus: stripeSub.status,
    mappedStatus,
    oldPlanId: existing.planId,
    newPlanId: resolvedPlanId ?? existing.planId,
  };
}
