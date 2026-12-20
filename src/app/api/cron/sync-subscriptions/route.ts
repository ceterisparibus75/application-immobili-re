import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { invalidateApiAccessCache } from "@/lib/public-api/access-cache";
import { stripeSubscriptionState, subscriptionStateChanged } from "@/lib/stripe-subscription-state";
import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { reportOwnersWithDoubleBilling } from "@/lib/owner-billing-anomalies";

/** Abonnements Stripe relus par exécution (rattrapage A308), les moins récemment vérifiés d'abord. */
const SYNC_BATCH_SIZE = 200;
/** Lignes CANCELED encore relues (fin de période, d'essai ou résiliation de moins de 90 jours). */
const CANCELED_RECHECK_DAYS = 90;

// 200 relectures Stripe séquentielles : au-delà des 60 s par défaut (relecture adverse).
export const maxDuration = 300;

/**
 * Cron job : vérifie les abonnements en essai dont le trial a expiré
 * et les passe en CANCELED si aucun paiement Stripe n'est associé.
 * Rattrape aussi l'état des abonnements Stripe vivants (statut, plan, dates) si la
 * clé est configurée (A308).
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

    // 2. Rattrapage des abonnements Stripe vivants (A308) : un webhook manqué ou reçu
    //    dans le désordre laissait en base un statut, un plan ou des dates périmés
    //    (fin de période, fin d'essai, résiliation prévue). Chaque abonnement non résilié
    //    est relu chez Stripe, les moins récemment vérifiés d'abord, par lot borné
    //    (SYNC_BATCH_SIZE) : l'écriture, même sans écart, rafraîchit `updatedAt` et fait
    //    tourner le lot d'un jour à l'autre. Les essais Stripe expirés en font partie.
    let stripeUpdated = 0;
    let stripeChecked = 0;
    let stripeFailed = 0;
    if (env.STRIPE_SECRET_KEY) {
      const { getStripe } = await import("@/lib/stripe");
      const stripe = getStripe();

      // Les lignes CANCELED récentes sont relues aussi (relecture adverse, B1) : une
      // résiliation écrite à tort (Stripe injoignable, webhook manqué) est rattrapée si
      // Stripe facture toujours l'abonnement.
      const recheckSince = new Date(now.getTime() - CANCELED_RECHECK_DAYS * 24 * 60 * 60 * 1000);
      const liveSubscriptions = await prisma.subscription.findMany({
        where: {
          stripeSubscriptionId: { not: null },
          society: NOT_DEMO_SOCIETY,
          OR: [
            { status: { not: "CANCELED" } },
            {
              status: "CANCELED",
              OR: [
                { currentPeriodEnd: { gte: recheckSince } },
                { canceledAt: { gte: recheckSince } },
                { trialEnd: { gte: recheckSince } },
              ],
            },
          ],
        },
        orderBy: { updatedAt: "asc" },
        take: SYNC_BATCH_SIZE,
        select: {
          id: true,
          updatedAt: true,
          societyId: true,
          stripeSubscriptionId: true,
          planId: true,
          status: true,
          stripePriceId: true,
          currentPeriodEnd: true,
          trialEnd: true,
          cancelAt: true,
        },
      });

      for (const sub of liveSubscriptions) {
        // Un webhook peut résilier ou reprogrammer le même abonnement pendant l’appel Stripe.
        const unchanged = {
          id: sub.id, stripeSubscriptionId: sub.stripeSubscriptionId, updatedAt: sub.updatedAt,
          status: sub.status, cancelAt: sub.cancelAt,
        };
        try {
          const stripeSub = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId!);
          const state = stripeSubscriptionState(stripeSub, sub.planId);
          const changed = subscriptionStateChanged(sub, state);
          stripeChecked++;
          // Écriture conditionnelle : si un webhook a remplacé l'abonnement courant
          // entre-temps, l'état de l'ancien abonnement n'est pas recopié.
          const write = () =>
            prisma.subscription.updateMany({
              where: unchanged,
              data: {
                planId: state.planId,
                status: state.status,
                ...(state.stripePriceId ? { stripePriceId: state.stripePriceId } : {}),
                currentPeriodEnd: state.currentPeriodEnd,
                trialEnd: state.trialEnd,
                cancelAt: state.cancelAt,
              },
            });
          const result = await write();
          if (changed && result.count > 0) {
            await invalidateApiAccessCache(); // contrôle d'offre de l'API publique
            stripeUpdated++;
          }
        } catch (err) {
          // Abonnement inconnu chez Stripe : résilié côté base (statut seul), sans
          // toucher aux lignes déjà résiliées ni aux autres colonnes.
          if ((err as { code?: unknown })?.code === "resource_missing") {
            const result = await prisma.subscription
              .updateMany({
                where: { ...unchanged, NOT: { status:"CANCELED" } },
                data: { status: "CANCELED" },
              })
              .catch((error) => {
                console.error("[sync-subscriptions] Échec de la résiliation locale", sub.id, error);
                return null;
              });
            if (!result) {
              stripeFailed++;
              continue;
            }
            if (result.count === 0 && sub.status === "CANCELED") {
              // Même une résiliation déjà connue doit quitter la tête du lot.
              try {
                await prisma.subscription.updateMany({
                  where: unchanged,
                  data: { updatedAt: now },
                });
              } catch (error) {
                stripeFailed++;
                console.error("[sync-subscriptions] Échec de la rotation des résiliations", sub.id, error);
                continue;
              }
            }
            stripeChecked++;
            if (result.count > 0) {
              await invalidateApiAccessCache();
              stripeUpdated++;
            }
            continue;
          }
          stripeFailed++;
          console.error(`[sync-subscriptions] Error syncing ${sub.stripeSubscriptionId}:`, err);
          // Tentative datée même en échec : l'abonnement passe en fin de file et ne
          // bloque pas le lot des jours suivants.
          await prisma.subscription
            .updateMany({ where: unchanged, data: { updatedAt: new Date() } })
            .catch(() => undefined);
        }
      }
    }

    // 3. Propriétaires facturés deux fois (relecture R15, I4) : contrôle sur l'état en
    //    base, après la synchronisation — l'alerte « résiliation annulée » du webhook peut
    //    ne jamais partir. Signalement dédoublonné par jour ; jamais bloquant.
    const doubleBillingReported = await reportOwnersWithDoubleBilling(now).catch((error) => {
      console.error("[sync-subscriptions] contrôle des propriétaires facturés deux fois", error);
      return 0;
    });

    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
    // L'expiration des essais (requête unique) compte comme une opération réussie.
    return cronJsonResponse(
      { expiredTrials: expiredTrials.count, stripeUpdated, stripeFailed, doubleBillingReported },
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
