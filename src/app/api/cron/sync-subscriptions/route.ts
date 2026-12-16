import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { invalidateApiAccessCache } from "@/lib/public-api/access-cache";

/**
 * Cron job : vérifie les abonnements en essai dont le trial a expiré
 * et les passe en CANCELED si aucun paiement Stripe n'est associé.
 * Synchronise aussi les abonnements Stripe actifs si la clé est configurée.
 *
 * Schedule recommandé : quotidien à 6h30
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");

  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorise" }, { status: 401 });
  }

  try {
    const now = new Date();

    // 1. Expirer les essais gratuits dépassés (sans client Stripe = essai implicite)
    const expiredTrials = await prisma.subscription.updateMany({
      where: {
        status: "TRIALING",
        trialEnd: { lt: now },
        stripeCustomerId: null, // Essai implicite uniquement
      },
      data: {
        status: "CANCELED",
      },
    });
    if (expiredTrials.count > 0) await invalidateApiAccessCache(); // contrôle d'offre de l'API publique

    // 2. Pour les abonnements Stripe en TRIALING dont le trial est dépassé,
    //    on les laisse car Stripe gère la transition via webhook.
    //    Mais si le webhook a raté, on corrige ici.
    let stripeUpdated = 0;
    let stripeChecked = 0;
    let stripeFailed = 0;
    if (env.STRIPE_SECRET_KEY) {
      const { getStripe } = await import("@/lib/stripe");
      const stripe = getStripe();

      const staleTrials = await prisma.subscription.findMany({
        where: {
          status: "TRIALING",
          trialEnd: { lt: now },
          stripeSubscriptionId: { not: null },
        },
        select: { id: true, societyId: true, stripeSubscriptionId: true },
      });

      for (const sub of staleTrials) {
        try {
          const stripeSub = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId!);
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
          const newStatus = statusMap[stripeSub.status] ?? "INCOMPLETE";
          stripeChecked++;
          if (newStatus !== "TRIALING") {
            await prisma.subscription.update({
              where: { id: sub.id },
              data: { status: newStatus as "ACTIVE" | "PAST_DUE" | "CANCELED" | "UNPAID" | "INCOMPLETE" },
            });
            await invalidateApiAccessCache(); // contrôle d'offre de l'API publique
            stripeUpdated++;
          }
        } catch (err) {
          stripeFailed++;
          console.error(`[sync-subscriptions] Error syncing ${sub.stripeSubscriptionId}:`, err);
        }
      }
    }

    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
    // L'expiration des essais (requête unique) compte comme une opération réussie.
    return cronJsonResponse(
      { expiredTrials: expiredTrials.count, stripeUpdated, stripeFailed },
      { succeeded: 1 + stripeChecked, failed: stripeFailed }
    );
  } catch (error) {
    console.error("[cron/sync-subscriptions]", error);
    return NextResponse.json(
      { error: "Erreur lors de la synchronisation des abonnements" },
      { status: 500 }
    );
  }
}
