import { NextRequest, NextResponse } from "next/server";
import { getStripe } from "@/lib/stripe";
import { invoiceOutstanding } from "@/lib/invoice-outstanding";
import { INVOICE_REMAINING_DUE_SELECT, UNPAID_EPSILON } from "@/lib/invoice-unpaid";
import { prisma } from "@/lib/prisma";
import type Stripe from "stripe";
import { env } from "@/lib/env";
import { enforceWebhookRateLimit } from "@/lib/webhook-rate-limit";
import { createInternalNotification as createNotification } from "@/lib/notifications-internal";
import { becamePaid, emitPaymentOutcome } from "@/lib/webhooks/business-events";

/**
 * Webhook Stripe Connect — événements relatifs aux comptes connectés
 * (paiements des locataires, statut des comptes, etc.).
 *
 * Séparé du webhook subscription (/api/webhooks/stripe) pour :
 * - isoler les secrets (chaque endpoint a son propre STRIPE_WEBHOOK_SECRET)
 * - filtrer les événements (les événements Connect ont un champ `account`)
 * - éviter les collisions checkout.session.completed entre plan MyGestia et
 *   paiement locataire.
 */

export async function POST(request: NextRequest) {
  const rateLimitResponse = await enforceWebhookRateLimit(request, "stripe-connect");
  if (rateLimitResponse) return rateLimitResponse;

  const body = await request.text();
  const signature = request.headers.get("stripe-signature");
  const secret = env.STRIPE_CONNECT_WEBHOOK_SECRET;

  if (!signature || !secret) {
    return NextResponse.json({ error: "Missing signature or webhook secret" }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(body, signature, secret);
  } catch (err) {
    console.error("[stripe-connect webhook] Signature verification failed:", err);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed":
        await handleCheckoutCompleted(event.data.object as Stripe.Checkout.Session, event.account);
        break;
      case "account.updated":
        await handleAccountUpdated(event.data.object as Stripe.Account, event.account);
        break;
      case "account.application.deauthorized":
        // Le bailleur a désautorisé depuis son dashboard Stripe : on nettoie
        await handleAccountDeauthorized(event.account);
        break;
      default:
        // Log léger pour ne pas polluer
        break;
    }
    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("[stripe-connect webhook] Handler error:", err);
    return NextResponse.json({ error: "Handler error" }, { status: 500 });
  }
}

/**
 * Enregistre le paiement d'une session Checkout payée.
 *
 * Idempotence : la session Stripe (`session.id`) est la clé du paiement
 * (`Payment.reference`). Le contrôle « déjà enregistrée ? », le calcul du reste
 * dû et la création se font dans une même transaction, après verrouillage de la
 * ligne de la facture (`SELECT … FOR UPDATE`) : deux livraisons simultanées du
 * même événement (ou de deux sessions de la même facture) sont sérialisées et
 * la seconde voit le paiement de la première. Plusieurs sessions partielles
 * légitimes d'une même facture restent possibles (pas de blocage sur
 * `stripePaymentPaidAt`, qui ne garde que la date du dernier paiement en ligne).
 */
async function handleCheckoutCompleted(
  session: Stripe.Checkout.Session,
  eventAccount: string | null | undefined
) {
  const invoiceId = session.metadata?.mygestia_invoice_id;
  if (!invoiceId) return;

  // Un événement Connect doit provenir d'un compte connecté.
  if (!eventAccount) {
    console.error("[stripe-connect webhook] checkout.session.completed sans compte connecté — ignoré");
    return;
  }

  if (session.payment_status !== "paid") return;
  if (session.currency && session.currency.toLowerCase() !== "eur") {
    console.error(`[stripe-connect webhook] Devise ${session.currency} inattendue pour la facture ${invoiceId}`);
    return;
  }

  const amountCents = session.amount_total ?? 0;
  const amount = amountCents / 100;

  let excessAlert: StripeExcessAlert | null = null;
  // Webhooks (API publique), émis après la transaction réussie.
  let outcome: { societyId: string; paymentIds: string[]; paidInvoiceIds: string[] } | null = null;
  await prisma.$transaction(async (tx) => {
    // Verrou de ligne : sérialise les livraisons concurrentes pour cette facture.
    await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${invoiceId} FOR UPDATE`;

    const invoice = await tx.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        id: true,
        societyId: true,
        tenantId: true,
        leaseId: true,
        invoiceNumber: true,
        totalTTC: true,
        creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
        status: true,
        payments: { select: { amount: true, reference: true } },
        society: { select: { stripeConnectId: true } },
      },
    });
    if (!invoice) return;

    // Le compte émetteur doit être celui de la société de la facture : sinon un
    // bailleur pourrait « payer » la facture d'un autre via son propre compte.
    if (!invoice.society?.stripeConnectId || invoice.society.stripeConnectId !== eventAccount) {
      console.error(
        `[stripe-connect webhook] Compte ${eventAccount} différent de celui de la société de la facture ${invoice.id} — ignoré`
      );
      return;
    }

    // Session déjà enregistrée (nouvelle livraison du même événement) : rien à faire.
    if (invoice.payments.some((payment) => payment.reference === session.id)) return;

    const remaining = invoiceOutstanding(invoice, { basis: "locataire" });

    if (!(amount > 0)) {
      console.error(`[stripe-connect webhook] Montant ${amount} invalide (facture ${invoice.id}) — ignoré`);
      return;
    }

    // Anomalie A06 (17/12/2026) : l'argent encaissé par Stripe est toujours
    // enregistré. Paiement plafonné au reste dû ; l'excédent (avoir émis après
    // l'ouverture du lien, paiement en double…) est inscrit au crédit du
    // locataire (reprise créditrice, convention TenantBalanceAdjustment) et
    // signalé aux gestionnaires. Jamais ignoré silencieusement.
    const applied = Math.round(Math.min(amount, remaining) * 100) / 100;
    const excess = Math.round((amount - applied) * 100) / 100;

    if (applied > UNPAID_EPSILON) {
      const isFullyPaid = applied >= remaining - UNPAID_EPSILON;
      const payment = await tx.payment.create({
        data: {
          invoiceId: invoice.id,
          amount: applied,
          paidAt: new Date(),
          method: "carte",
          reference: session.id,
          notes: `Paiement en ligne Stripe — session ${session.id}`,
          isReconciled: false,
        },
      });
      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          stripePaymentPaidAt: new Date(),
          status: isFullyPaid ? "PAYE" : "PARTIELLEMENT_PAYE",
        },
      });
      outcome = {
        societyId: invoice.societyId,
        paymentIds: [payment.id],
        paidInvoiceIds: becamePaid(invoice.status, isFullyPaid ? "PAYE" : "PARTIELLEMENT_PAYE") ? [invoice.id] : [],
      };
    }

    if (excess > UNPAID_EPSILON) {
      // Idempotence : la session sert de référence de la reprise créditrice.
      const already = await tx.tenantBalanceAdjustment.findFirst({
        where: { societyId: invoice.societyId, tenantId: invoice.tenantId, reference: session.id },
        select: { id: true },
      });
      if (already) return;
      await tx.tenantBalanceAdjustment.create({
        data: {
          societyId: invoice.societyId,
          tenantId: invoice.tenantId,
          leaseId: invoice.leaseId ?? null,
          label: `Trop-perçu paiement en ligne — facture ${invoice.invoiceNumber ?? invoice.id}`,
          amount: -excess,
          dueDate: new Date(),
          reference: session.id,
          notes: `Stripe a encaissé ${amount.toFixed(2)} € pour un reste dû de ${remaining.toFixed(2)} € : excédent de ${excess.toFixed(2)} € porté au crédit du locataire (à rembourser ou à imputer).`,
          source: "STRIPE_TROP_PERCU",
        },
      });
      console.error(
        `[stripe-connect webhook] Trop-perçu de ${excess.toFixed(2)} € sur la facture ${invoice.id} (session ${session.id}) — porté au crédit du locataire`
      );
      excessAlert = { societyId: invoice.societyId, invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, excess };
    }
  });

  const emitted = outcome as { societyId: string; paymentIds: string[]; paidInvoiceIds: string[] } | null;
  if (emitted) await emitPaymentOutcome(emitted.societyId, emitted);
  if (excessAlert) await notifyStripeExcess(excessAlert);
}

type StripeExcessAlert = { societyId: string; invoiceId: string; invoiceNumber: string | null; excess: number };

/** Alerte des gestionnaires de la société (hors transaction, non bloquante). */
async function notifyStripeExcess(alert: StripeExcessAlert) {
  try {
    const managers = await prisma.userSociety.findMany({
      where: { societyId: alert.societyId, role: { in: ["GESTIONNAIRE", "ADMIN_SOCIETE"] } },
      select: { userId: true },
      take: 5,
    });
    for (const manager of managers ?? []) {
      await createNotification({
        userId: manager.userId,
        societyId: alert.societyId,
        type: "PAYMENT_RECEIVED",
        title: "Trop-perçu sur un paiement en ligne",
        message: `Le paiement en ligne de la facture ${alert.invoiceNumber ?? ""} dépasse le reste dû de ${alert.excess.toFixed(2)} € : l'excédent est inscrit au crédit du locataire.`,
        link: `/facturation/${alert.invoiceId}`,
      });
    }
  } catch (error) {
    console.error("[stripe-connect webhook] Alerte de trop-perçu non envoyée", error);
  }
}

async function handleAccountUpdated(account: Stripe.Account, eventAccount: string | null | undefined) {
  // L'événement doit émaner du compte qu'il décrit.
  if (eventAccount && eventAccount !== account.id) return;
  const society = await prisma.society.findFirst({
    where: { stripeConnectId: account.id },
    select: { id: true },
  });
  if (!society) return;
  const status = account.charges_enabled && account.payouts_enabled ? "active" : "pending";
  await prisma.society.update({
    where: { id: society.id },
    data: { stripeConnectStatus: status },
  });
}

async function handleAccountDeauthorized(stripeAccountId: string | null | undefined) {
  if (!stripeAccountId) return;
  const society = await prisma.society.findFirst({
    where: { stripeConnectId: stripeAccountId },
    select: { id: true },
  });
  if (!society) return;
  await prisma.society.update({
    where: { id: society.id },
    data: {
      stripeConnectId: null,
      stripeConnectStatus: null,
      stripeConnectAt: null,
    },
  });
}
