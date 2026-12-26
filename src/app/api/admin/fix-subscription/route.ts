import { getFullSession } from "@/lib/auth-session";
import { requireSuperAdmin } from "@/lib/permissions";
import { stripeSubscriptionState } from "@/lib/stripe-subscription-state";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { verifyCronSecret } from "@/lib/cron-auth";
import { invalidateApiAccessCache } from "@/lib/public-api/access-cache";

export async function POST(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const session = await getFullSession();
  if (!session?.user?.id) return new NextResponse(null, { status: 401 });
  try {
    await requireSuperAdmin(session.user.id);
  } catch {
    return new NextResponse(null, { status: 403 });
  }
  const results = { found: 0, synced: 0 };

  try {
    // 1. Lister les souscriptions Stripe récentes (dernières 100)
    const stripeSubscriptions = await getStripe().subscriptions.list({
      limit: 100,
      status: "all",
    });

    results.found = stripeSubscriptions.data.length;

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
          continue;
        }

        // Traiter avec le societyId trouvé via la session
        await syncSubscription(sid, stripeSub, results);
        continue;
      }

      await syncSubscription(societyId, stripeSub, results);
    }

  } catch {
    return NextResponse.json({ error: "Synchronisation interrompue" }, { status: 502 });
  }
  return NextResponse.json(results);
}

async function syncSubscription(
  societyId: string,
  stripeSub: { id: string; status: string; customer: string | { id: string }; items: { data: Array<{ price?: { id: string }; current_period_end?: number }> }; metadata: Record<string, string>; trial_start: number | null; trial_end: number | null; cancel_at: number | null; cancel_at_period_end?: boolean | null; canceled_at: number | null },
  results: { synced: number }
) {
  const customerId = typeof stripeSub.customer === "string" ? stripeSub.customer : stripeSub.customer.id;
  // Vérifier qu'une subscription existe en BDD pour cette société
  const existing = await prisma.subscription.findUnique({ where: { societyId } });
  if (!existing) {
    return;
  }

  // Traduction commune de l'état Stripe (relecture R15, M2) : statut, formule (prix, puis
  // métadonnée, puis fiche), période, essai et résiliation programmée.
  const state = stripeSubscriptionState(stripeSub as Parameters<typeof stripeSubscriptionState>[0], existing.planId);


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

  results.synced++;
}
