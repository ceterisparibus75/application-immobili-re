import { NextRequest, NextResponse } from "next/server";
import { getStripe } from "@/lib/stripe";
import { invoiceOutstanding } from "@/lib/invoice-outstanding";
import { INVOICE_REMAINING_DUE_SELECT } from "@/lib/invoice-unpaid";
import { roundCents } from "@/lib/invoice-rounding";
import { prisma } from "@/lib/prisma";
import type Stripe from "stripe";
import { env } from "@/lib/env";
import { enforceWebhookRateLimit } from "@/lib/webhook-rate-limit";
import { createInternalNotification as createNotification } from "@/lib/notifications-internal";
import { becamePaid, emitPaymentOutcome } from "@/lib/webhooks/business-events";
import { reportError } from "@/lib/non-blocking-log";
import { STRIPE_EXCESS_SOURCE, stripeExcessInvoiceMarker, stripeExcessLabel } from "@/lib/stripe-excess";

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
 * Idempotence stricte (audit A299, 16/12/2026) : une session Stripe n'est
 * enregistrée qu'UNE fois, quel que soit l'état de la facture au moment d'une
 * nouvelle livraison. Ses identifiants — session (`session.id`, référence du
 * paiement et de la reprise de trop-perçu) et paiement Stripe
 * (`payment_intent`, repris dans les notes) — sont recherchés parmi les
 * paiements de la facture ET parmi les reprises du locataire, avant toute
 * écriture et sous le verrou de ligne de la facture (`SELECT … FOR UPDATE`) :
 * deux livraisons simultanées sont sérialisées et la seconde voit ce
 * qu'a écrit la première. Avant ce correctif, seule la table des paiements
 * était consultée : une session enregistrée entièrement en trop-perçu (facture
 * déjà soldée par un prélèvement) était réimputée à la facture quand le rejet du
 * prélèvement l'avait rouverte, tout en gardant le crédit (−1 000 € fictifs).
 * Un événement Stripe ne concerne qu'une session : l'identifiant d'événement est
 * couvert par celui de la session.
 *
 * Plusieurs sessions partielles légitimes d'une même facture restent possibles
 * (`stripePaymentPaidAt` ne garde que la date du dernier paiement en ligne et
 * ne bloque plus rien, cf. A300).
 *
 * Montants en centimes entiers (A301) : tout centime encaissé est soit imputé
 * à la facture, soit porté au crédit du locataire.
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
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    console.error(`[stripe-connect webhook] Montant ${amountCents} centimes invalide (facture ${invoiceId}) — ignoré`);
    return;
  }
  const amount = amountCents / 100;
  const paymentIntentId = stripePaymentIntentId(session);
  const keys = stripeSessionKeys(session.id, paymentIntentId);
  const trace = paymentIntentId ? `session ${session.id}, paiement ${paymentIntentId}` : `session ${session.id}`;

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
        invoiceType: true,
        totalTTC: true,
        isThirdPartyManaged: true,
        expectedNetAmount: true,
        creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
        status: true,
        payments: { select: { amount: true, reference: true, notes: true, method: true } },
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

    // Session déjà enregistrée — en paiement OU en trop-perçu (A299) : rien à faire,
    // même si la facture a été rouverte depuis (rejet d'un prélèvement). Les notes
    // ne sont lues que sur les lignes écrites par ce webhook (paiement carte,
    // reprise STRIPE_TROP_PERCU) : une note manuelle citant la session ne suffit pas.
    // Reprises cherchées dans toute la société (le locataire a pu changer).
    if (invoice.payments.some((payment) => matchesStripeKeys(payment, keys, payment.method === "carte"))) {
      console.error(`[stripe-connect webhook] Session déjà enregistrée en paiement (${trace}, facture ${invoice.id}) — livraison ignorée`);
      return;
    }
    const adjustments = await tx.tenantBalanceAdjustment.findMany({
      where: {
        societyId: invoice.societyId,
        OR: [{ reference: { in: keys } }, { source: STRIPE_EXCESS_SOURCE }],
      },
      select: { reference: true, notes: true, source: true },
    });
    if (adjustments.some((adjustment) => matchesStripeKeys(adjustment, keys, adjustment.source === STRIPE_EXCESS_SOURCE))) {
      console.error(`[stripe-connect webhook] Session déjà enregistrée en trop-perçu (${trace}, facture ${invoice.id}) — livraison ignorée`);
      return;
    }

    // Facture qui ne se règle pas (brouillon, annulée, irrécouvrable, avoir,
    // quittance) : son statut n'est jamais modifié, tout l'encaissement va au
    // crédit du locataire (même garde que le webhook GoCardless).
    const notPayable =
      NOT_PAYABLE_STATUSES.includes(invoice.status) || invoice.invoiceType === "AVOIR" || invoice.invoiceType === "QUITTANCE";
    const remaining = notPayable ? 0 : invoiceOutstanding(invoice, { basis: "locataire" });
    const remainingCents = Math.round(roundCents(remaining) * 100);

    // Anomalie A06 (17/12/2026) : l'argent encaissé par Stripe est toujours
    // enregistré. Paiement plafonné au reste dû ; l'excédent (avoir émis après
    // l'ouverture du lien, facture soldée par un autre moyen pendant que
    // l'ancien lien restait ouvert, paiement en double…) est inscrit UNE fois au
    // crédit du locataire (reprise créditrice, convention
    // TenantBalanceAdjustment) et signalé aux gestionnaires. Jamais ignoré, au
    // centime près (A301 : l'ancien seuil de 0,01 € des impayés faisait
    // disparaître un trop-perçu d'un centime).
    const appliedCents = Math.max(0, Math.min(amountCents, remainingCents));
    const excessCents = amountCents - appliedCents;
    const applied = appliedCents / 100;
    const excess = excessCents / 100;

    if (appliedCents > 0) {
      const isFullyPaid = appliedCents >= remainingCents;
      // Facture en litige : elle le reste tant qu'un reste dû subsiste (comme GoCardless).
      const nextStatus = isFullyPaid ? "PAYE" : invoice.status === "LITIGIEUX" ? "LITIGIEUX" : "PARTIELLEMENT_PAYE";
      const payment = await tx.payment.create({
        data: {
          invoiceId: invoice.id,
          amount: applied,
          paidAt: new Date(),
          method: "carte",
          reference: session.id,
          notes: `Paiement en ligne Stripe — ${trace}`,
          isReconciled: false,
        },
      });
      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          stripePaymentPaidAt: new Date(),
          status: nextStatus,
        },
      });
      outcome = {
        societyId: invoice.societyId,
        paymentIds: [payment.id],
        paidInvoiceIds: becamePaid(invoice.status, nextStatus) ? [invoice.id] : [],
      };
    }

    if (excessCents > 0) {
      await tx.tenantBalanceAdjustment.create({
        data: {
          societyId: invoice.societyId,
          tenantId: invoice.tenantId,
          leaseId: invoice.leaseId ?? null,
          label: stripeExcessLabel(invoice.invoiceNumber, invoice.id),
          amount: -excess,
          dueDate: new Date(),
          reference: session.id,
          notes: `${notPayable ? `Facture ${statusLabel(invoice.status, invoice.invoiceType)} : rien n'est imputé. ` : ""}Stripe a encaissé ${amount.toFixed(2)} € pour un reste dû de ${(remainingCents / 100).toFixed(2)} € : excédent de ${excess.toFixed(2)} € porté au crédit du locataire (à rembourser ou à imputer). ${trace}. ${stripeExcessInvoiceMarker(invoice.id)}`,
          source: STRIPE_EXCESS_SOURCE,
        },
      });
      console.error(
        `[stripe-connect webhook] Trop-perçu de ${excess.toFixed(2)} € sur la facture ${invoice.id} (${trace}) — porté au crédit du locataire`
      );
      excessAlert = {
        societyId: invoice.societyId, invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, excess,
        notPayableLabel: notPayable ? statusLabel(invoice.status, invoice.invoiceType) : null,
      };
    }
  });

  // Après la transaction validée : une panne d'envoi ne doit pas faire répondre
  // 500 (le rejeu de Stripe serait ignoré et l'événement définitivement perdu).
  const emitted = outcome as { societyId: string; paymentIds: string[]; paidInvoiceIds: string[] } | null;
  if (emitted) {
    try {
      await emitPaymentOutcome(emitted.societyId, emitted);
    } catch (error) {
      reportError("stripe-connect.emit-payment-outcome", error, { invoiceId, sessionId: session.id });
    }
  }
  if (excessAlert) await notifyStripeExcess(excessAlert);
}

const NOT_PAYABLE_STATUSES: string[] = ["BROUILLON", "ANNULEE", "IRRECOUVRABLE"];

function statusLabel(status: string, invoiceType: string): string {
  if (invoiceType === "AVOIR") return "de type avoir";
  if (invoiceType === "QUITTANCE") return "de type quittance";
  return status === "BROUILLON" ? "en brouillon" : status === "ANNULEE" ? "annulée" : "irrécouvrable";
}

function stripePaymentIntentId(session: Stripe.Checkout.Session): string | null {
  const pi = session.payment_intent;
  if (!pi) return null;
  return typeof pi === "string" ? pi : pi.id ?? null;
}

function stripeSessionKeys(sessionId: string, paymentIntentId: string | null): string[] {
  return paymentIntentId ? [sessionId, paymentIntentId] : [sessionId];
}

/**
 * Vrai si la ligne (paiement ou reprise) porte un identifiant de la session :
 * en référence, ou dans les notes (forme « session cs_…, paiement pi_… »).
 * Les identifiants Stripe (`cs_`, `pi_` + 24 caractères au moins) ne peuvent
 * pas se confondre par inclusion.
 */
function matchesStripeKeys(
  row: { reference: string | null; notes?: string | null },
  keys: string[],
  writtenByWebhook: boolean,
): boolean {
  return keys.some(
    (key) =>
      row.reference === key ||
      Boolean(writtenByWebhook && row.notes && new RegExp(`\\b${escapeRegExp(key)}\\b`).test(row.notes))
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type StripeExcessAlert = {
  societyId: string; invoiceId: string; invoiceNumber: string | null; excess: number;
  /** Facture qui ne se règle pas (brouillon, annulée…) : tout le montant est au crédit. */
  notPayableLabel: string | null;
};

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
        message: alert.notPayableLabel
          ? `Un paiement en ligne de ${alert.excess.toFixed(2)} € a été reçu pour la facture ${alert.invoiceNumber ?? ""}, ${alert.notPayableLabel} : le montant est inscrit au crédit du locataire, la facture est inchangée.`
          : `Le paiement en ligne de la facture ${alert.invoiceNumber ?? ""} dépasse le reste dû de ${alert.excess.toFixed(2)} € : l'excédent est inscrit au crédit du locataire.`,
        link: `/facturation/${alert.invoiceId}`,
        // Alerte non désactivable (décision du 16/12/2026), distincte de « Prélèvement confirmé ».
        preferenceKey: "PAYMENT_EXCESS",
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
    where: { id: society.id, stripeConnectId:account.id },
    data: { stripeConnectStatus: status },
  });
}

async function handleAccountDeauthorized(stripeAccountId: string | null | undefined) {
  if (!stripeAccountId) return;
  // La notification signée confirme le retrait distant même si le traitement
  // horaire a été interrompu entre la réponse Stripe et son écriture locale.
  await prisma.stripeFollowUp.updateMany({
    where: {disconnectId:stripeAccountId,connected:false},
    data: {disconnectId:null},
  });
  const society = await prisma.society.findFirst({
    where: { stripeConnectId: stripeAccountId },
    select: { id: true },
  });
  if (!society) return;
  await prisma.$transaction([
    prisma.society.update({
      where: { id: society.id, stripeConnectId:stripeAccountId },
      data: {
        stripePendingRequest:null, stripePendingId:null, stripePendingActor:null, stripePendingAt:null,
        stripeConnectId: null,
        stripeConnectStatus: null,
        stripeConnectAt: null,
      },
    }),
    // Sessions mémorisées de l'ancien compte oubliées (revue A299).
    prisma.invoice.updateMany({
      where: { societyId: society.id, stripeCheckoutSessionId: { not: null } },
      data: { stripeCheckoutSessionId: null, stripePaymentUrl: null },
    }),
  ]);
}
