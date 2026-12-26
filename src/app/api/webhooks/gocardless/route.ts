import { recentDelivery, processDelivery, PendingDelivery } from "@/lib/webhook-delivery";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import type { InvoiceStatus, SepaPaymentStatus } from "@/generated/prisma/client";
import { createCustomerPaymentJournalEntry } from "@/lib/accounting-automation";
import { invoiceOutstanding, invoicePaidAmount, invoiceCreditedAmount } from "@/lib/invoice-outstanding";
import { INVOICE_REMAINING_DUE_SELECT, UNPAID_EPSILON } from "@/lib/invoice-unpaid";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { getPayment, validateGocardlessWebhook } from "@/lib/gocardless-sepa";
import { createInternalNotification as createNotification } from "@/lib/notifications-internal";
import { filterRecipientsByPreference } from "@/lib/notification-preferences-server";
import { enforceWebhookRateLimit } from "@/lib/webhook-rate-limit";
import { becamePaid, emitInvoiceEvents, emitPaymentOutcome } from "@/lib/webhooks/business-events";
import { reportError } from "@/lib/non-blocking-log";
import { STRIPE_EXCESS_SOURCE, stripeExcessInvoiceMarker, stripeExcessLabel } from "@/lib/stripe-excess";

export async function POST(req: NextRequest) {
  const rateLimitResponse = await enforceWebhookRateLimit(req, "gocardless");
  if (rateLimitResponse) return rateLimitResponse;

  const rawBody = Buffer.from(await req.arrayBuffer());
  const signature = req.headers.get("webhook-signature") ?? "";

  try {
    if (!validateGocardlessWebhook(rawBody, signature)) {
      return NextResponse.json({ error: "Signature invalide" }, { status: 401 });
    }
  } catch {
    return NextResponse.json({ error: "Webhook secret manquant" }, { status: 500 });
  }

  let body: { events: GcEvent[] };
  try {
    body = JSON.parse(rawBody.toString());
  } catch {
    return NextResponse.json({ error: "JSON invalide" }, { status: 400 });
  }
  if (!Array.isArray(body?.events)) return new NextResponse(null, { status: 400 });

  let invalid = false;
  let pending = false;
  for (const event of body.events) {
    if (typeof event?.id !== "string" || !event.id || !recentDelivery(event.created_at)) {
      invalid = true;
      continue;
    }
    try {
      await processDelivery("gocardless", event.id, () => handleEvent(event));
    } catch (error) {
      if (error instanceof PendingDelivery) {
        pending = true;
        continue;
      }
      console.error("Échec du traitement GoCardless", event.id);
      return NextResponse.json({ error: "Traitement du prélèvement à reprendre" }, { status: 500 });
    }
  }

  if (pending) return new NextResponse(null, { status: 503, headers: { "Retry-After": "60" } });
  if (invalid) return NextResponse.json({ error: "Événement invalide ou expiré" }, { status: 400 });
  return NextResponse.json({ ok: true });
}

interface GcEvent {
  id: string;
  created_at?: string;
  resource_type: string;
  action: string;
  links: Record<string, string>;
  details?: { cause?: string; description?: string };
}

async function handleEvent(event: GcEvent) {
  const { resource_type, action, links } = event;

  // ── Mandats ────────────────────────────────────────────────
  if (resource_type === "mandates") {
    if (!links?.mandate) return;
    const mandate = await prisma.sepaMandate.findFirst({
      where: { gocardlessId: links.mandate },
    });
    if (!mandate) throw new PendingDelivery();

    const statusMap: Record<string, string> = {
      active: "ACTIVE",
      submitted: "SUBMITTED",
      failed: "FAILED",
      cancelled: "CANCELLED",
      expired: "EXPIRED",
    };

    const newStatus = statusMap[action] ?? mandate.status;
    await prisma.sepaMandate.update({
      where: { id: mandate.id },
      data: { status: newStatus as import("@/generated/prisma/client").SepaMandateStatus },
    });
  }

  // ── Paiements ──────────────────────────────────────────────
  if (resource_type === "payments") {
    const invoice = await applyPaymentEvent(event);
    if (!invoice) return;
    revalidateSocietyAnalytics(invoice.societyId);

    // Notification propriétaire
    const society = await prisma.society.findUnique({
      where: { id: invoice.societyId },
      include: { userSocieties: { where: { role: { in: ["GESTIONNAIRE", "ADMIN_SOCIETE"] } }, take: 1 } },
    });

    if (society?.userSocieties[0]) {
      const userId = society.userSocieties[0].userId;
      if (action === "confirmed" || action === "paid_out") {
        await createNotification({
          userId,
          societyId: invoice.societyId,
          type: "PAYMENT_RECEIVED",
          title: "Prélèvement SEPA confirmé",
          message: `Le prélèvement pour la facture ${invoice.invoiceNumber} a été confirmé.`,
          link: `/facturation/${invoice.id}`,
        });
      } else if (action !== "submitted") {
        await createNotification({
          userId,
          societyId: invoice.societyId,
          type: "SEPA_PAYMENT_FAILED",
          title: "Échec du prélèvement SEPA",
          message: `Le prélèvement pour la facture ${invoice.invoiceNumber} a échoué. ${event.details?.description ?? ""}`,
          link: `/facturation/${invoice.id}`,
        });
      }
    }
  }
}

const paymentStatuses = new Map<string, SepaPaymentStatus>([
  ["submitted", "SUBMITTED"], ["confirmed", "CONFIRMED"], ["paid_out", "PAID_OUT"],
  ["failed", "FAILED"], ["cancelled", "CANCELLED"], ["customer_approval_denied", "CUSTOMER_APPROVAL_DENIED"],
  ["charged_back", "CHARGED_BACK"],
]);

async function applyPaymentEvent(event: GcEvent) {
  const id = event.links?.payment;
  const next = paymentStatuses.get(event.action);
  if (!id || !next) return;
  const reference = "GC:" + id;
  const reversalRef = "GC-REV:" + id;
  const success = next === "CONFIRMED" || next === "PAID_OUT";
  // Un nouveau prélèvement peut avoir remplacé l’identifiant du précédent.
  const target = await prisma.invoice.findFirst({
    where: { OR: [{ sepaPaymentId: id }, { payments: { some: { reference, method: "SEPA" } } }] },
    select: { id: true, sepaPaymentId: true, societyId: true },
  });
  if (!target) throw new PendingDelivery();

  // Aucun appel réseau pendant le verrouillage de la facture.
  const remote = success && target.sepaPaymentId === id ? await getPayment(id) : null;
  if (remote && (remote.id !== id || remote.currency !== "EUR" || !Number.isSafeInteger(remote.amount)
    || remote.amount <= 0 || !remote.links?.mandate)) throw new Error("Paiement GoCardless incohérent");

  // Webhooks (API publique), émis après la transaction réussie.
  let webhookOutcome: { societyId: string; paymentIds: string[]; paidInvoiceIds: string[]; overdueInvoiceIds: string[] } | null = null;
  const applied = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${target.id} FOR UPDATE`;
    const inv = await tx.invoice.findUnique({
      where: { id: target.id, societyId: target.societyId },
      select: {
        ...INVOICE_REMAINING_DUE_SELECT, payments: { select: { amount: true, reference: true, method: true } },
        id: true, societyId: true, tenantId: true, invoiceNumber: true, invoiceType: true,
        sepaPaymentId: true, sepaStatus: true, status: true, dueDate: true,
      },
    });
    if (!inv || ["QUITTANCE", "AVOIR"].includes(inv.invoiceType)) return;
    const current = inv.sepaPaymentId === id;
    const prior = inv.payments.find((p) => p.reference === reference && p.method === "SEPA");
    if (inv.payments.some((p) => p.reference === reversalRef && p.method === "SEPA")) return;
    if (!current && (!prior || success || next === "SUBMITTED")) return;
    if (next === "SUBMITTED") {
      if (inv.sepaStatus === "PENDING_SUBMISSION") {
        await tx.invoice.update({ where: { id: inv.id }, data: { sepaStatus: next } });
      }
      return;
    }
    if (success && prior) {
      if (next === "PAID_OUT" && inv.sepaStatus === "CONFIRMED") {
        await tx.invoice.update({ where: { id: inv.id }, data: { sepaStatus: next } });
      }
      return;
    }
    if (success && inv.sepaStatus && ["FAILED", "CANCELLED", "CUSTOMER_APPROVAL_DENIED", "CHARGED_BACK"].includes(inv.sepaStatus)) return;
    if (!success && !prior && inv.sepaStatus === next) return;
    if (success) {
      if (!remote || ["pending_submission", "submitted"].includes(remote.status)) throw new PendingDelivery();
      if (!["confirmed", "paid_out"].includes(remote.status)) return;
      const mandate = await tx.sepaMandate.findFirst({
        where: { societyId: inv.societyId, tenantId: inv.tenantId, gocardlessId: remote.links.mandate },
        select: { id: true },
      });
      if (!mandate) throw new Error("Mandat incompatible");
    }

    const amount = success ? remote!.amount / 100 : prior ? -prior.amount : 0;
    let status: InvoiceStatus | undefined;
    if (amount) {
      const paidAt = success ? new Date(remote!.charge_date + "T12:00:00Z") : new Date(event.created_at ?? Date.now());
      const payment = await tx.payment.create({
        data: { invoiceId: inv.id, amount, paidAt, method: "SEPA", reference: success ? reference : reversalRef },
      });
      await createCustomerPaymentJournalEntry(tx, inv.societyId, payment.id);
      // Rejet d'un prélèvement : si un ancien lien carte payé pendant que la facture
      // était soldée a laissé un crédit (reprise STRIPE_TROP_PERCU de cette facture),
      // le gestionnaire est averti sous le même verrou qu'il reste à l'imputer
      // (audit A299 : aucune imputation automatique).
      if (amount < 0) await notifyStripeCreditToApply(tx, inv);
      const updated = { ...inv, payments: [...inv.payments, { amount }] };
      if (!["ANNULEE", "BROUILLON", "IRRECOUVRABLE"].includes(inv.status)) {
        if (invoiceOutstanding(updated, { basis: "locataire" }) <= UNPAID_EPSILON) status = "PAYE";
        else if (inv.status === "LITIGIEUX") status = "LITIGIEUX";
        else if (invoicePaidAmount(updated) + invoiceCreditedAmount(updated) > 0) status = "PARTIELLEMENT_PAYE";
        else status = inv.dueDate < new Date() ? "EN_RETARD" : "ENVOYEE";
      }
      webhookOutcome = {
        societyId: inv.societyId,
        paymentIds: amount > 0 ? [payment.id] : [],
        paidInvoiceIds: becamePaid(inv.status, status) ? [inv.id] : [],
        overdueInvoiceIds: status === "EN_RETARD" && inv.status !== "EN_RETARD" ? [inv.id] : [],
      };
    }
    await tx.invoice.update({
      where: { id: inv.id },
      data: { ...(current ? { sepaStatus: next } : {}), ...(status ? { status } : {}) },
    });
    return inv;
  });
  const outcome = webhookOutcome as { societyId: string; paymentIds: string[]; paidInvoiceIds: string[]; overdueInvoiceIds: string[] } | null;
  // Après la transaction validée : une panne d'envoi ne fait pas répondre 500 (le
  // rejeu serait ignoré par l'idempotence et l'événement perdu).
  if (outcome) {
    try {
      await emitPaymentOutcome(outcome.societyId, outcome);
      await emitInvoiceEvents(outcome.societyId, "invoice.overdue", outcome.overdueInvoiceIds);
    } catch (error) {
      reportError("gocardless.emit-payment-outcome", error, { paymentId: id });
    }
  }
  return applied;
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

async function notifyStripeCreditToApply(
  tx: Tx,
  inv: { id: string; societyId: string; tenantId: string; invoiceNumber: string | null },
) {
  const credit = await tx.tenantBalanceAdjustment.findFirst({
    where: {
      societyId: inv.societyId,
      tenantId: inv.tenantId,
      source: STRIPE_EXCESS_SOURCE,
      isReconciled: false,
      OR: [
        { notes: { contains: stripeExcessInvoiceMarker(inv.id) } },
        { label: stripeExcessLabel(inv.invoiceNumber, inv.id) },
      ],
    },
    select: { amount: true },
  });
  if (!credit) return;
  const managers = (await tx.userSociety.findMany({
    where: { societyId: inv.societyId, role: { in: ["GESTIONNAIRE", "ADMIN_SOCIETE"] } },
    select: { userId: true },
    take: 5,
  })) ?? [];
  // Règle unique des préférences (décision du 16/12/2026) : rejet SEPA = alerte obligatoire.
  const allowed = new Set(
    await filterRecipientsByPreference(managers.map((m) => m.userId), "SEPA_PAYMENT_FAILED", "inApp", tx),
  );
  for (const manager of managers) {
    if (!allowed.has(manager.userId)) continue;
    await tx.notification.create({
      data: {
        userId: manager.userId,
        societyId: inv.societyId,
        type: "SEPA_PAYMENT_FAILED",
        title: "Crédit carte à imputer",
        message: `Le prélèvement de la facture ${inv.invoiceNumber ?? ""} a été rejeté. Le locataire détient un crédit de ${Math.abs(Number(credit.amount)).toFixed(2)} € issu d'un paiement par carte sur cette facture : imputez ce crédit sur la facture plutôt que de le relancer.`,
        link: `/facturation/${inv.id}`,
      },
    });
  }
}
