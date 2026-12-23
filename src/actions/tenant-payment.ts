"use server";

import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, UNPAID_EPSILON } from "@/lib/invoice-unpaid";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import type { ActionResult } from "@/actions/society";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  buildConnectOAuthUrl,
  createInvoiceCheckoutSession,
  reuseInvoiceCheckout,
  isStripeConnectConfigured,
  retrieveConnectAccount,
  STRIPE_MIN_CHARGE_CENTS,
  stripeErrorMessage,
} from "@/lib/stripe-connect";
import { computeTenantBalances } from "@/lib/tenant-balances";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { verifyUserPassword } from "@/lib/bank-change";
import { planStripe, clearStripe } from "@/lib/stripe-delay";
import { recentAdminRefusal } from "@/lib/security-alerts";
import {
  STRIPE_CONNECT_NONCE_COOKIE,
  stripeConnectNonceCookieOptions,
} from "@/lib/stripe-connect-state";

// ─── Types publics ─────────────────────────────────────────────────────────

export type StripeConnectStatus =
  | "not_configured"
  | "not_connected"
  | "pending"
  | "active"
  | "disabled";

export interface StripeConnectOverview {
  status: StripeConnectStatus;
  accountId: string | null;
  connectedAt: string | null;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  serviceConfigured: boolean;
  pendingAt?: string;
  pendingRequest?: string;
}

// ─── Lecture du statut ─────────────────────────────────────────────────────

export async function getStripeConnectOverview(
  societyId: string
): Promise<ActionResult<StripeConnectOverview>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "facturation", permission: "read" });
    const society = await prisma.society.findUnique({
      where: { id: societyId },
      select: { stripeConnectId: true, stripeConnectStatus: true, stripeConnectAt: true, stripePendingAt: true, stripePendingRequest: true },
    });
    if (!society) return { success: false, error: "Société introuvable" };

    const pending = { pendingAt: society.stripePendingAt?.toISOString(), pendingRequest: society.stripePendingRequest ?? undefined };
    const serviceConfigured = isStripeConnectConfigured();
    if (!society.stripeConnectId) {
      return {
        success: true,
        data: {
          status: serviceConfigured ? "not_connected" : "not_configured",
          accountId: null,
          connectedAt: null,
          chargesEnabled: false,
          payoutsEnabled: false,
          detailsSubmitted: false,
          serviceConfigured, ...pending,
        },
      };
    }

    // Interroger Stripe pour l'état réel (charges/payouts) — fail-safe si down
    let chargesEnabled = false;
    let payoutsEnabled = false;
    let detailsSubmitted = false;
    let status: StripeConnectStatus = "pending";
    try {
      const account = await retrieveConnectAccount(society.stripeConnectId);
      chargesEnabled = Boolean(account.charges_enabled);
      payoutsEnabled = Boolean(account.payouts_enabled);
      detailsSubmitted = Boolean(account.details_submitted);
      status = chargesEnabled && payoutsEnabled ? "active" : "pending";
    } catch (err) {
      console.warn("[getStripeConnectOverview] retrieveConnectAccount", err);
      status = (society.stripeConnectStatus as StripeConnectStatus | null) ?? "pending";
    }

    return {
      success: true,
      data: {
        status,
        accountId: society.stripeConnectId,
        connectedAt: society.stripeConnectAt?.toISOString() ?? null,
        chargesEnabled,
        payoutsEnabled,
        detailsSubmitted,
        serviceConfigured, ...pending,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getStripeConnectOverview]", error);
    return { success: false, error: "Erreur lors de la récupération du statut" };
  }
}

// ─── Démarrage de la connexion OAuth ───────────────────────────────────────

export async function startStripeConnectOAuth(
  societyId: string,
  password?: string
): Promise<ActionResult<{ url: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "facturation", permission: "write" });
    // Le compte connecté reçoit les paiements par carte des locataires : mot de passe
    // exigé et administrateur récent refusé (revue de sécurité du 20/12/2026).
    const reauthError = await verifyUserPassword(context.userId, password);
    if (reauthError) return { success: false, error: reauthError };
    const recentRefusal = await recentAdminRefusal(context.userId, societyId);
    if (recentRefusal) return { success: false, error: recentRefusal };
    if (!isStripeConnectConfigured()) {
      return { success: false, error: "Le paiement en ligne n'est pas configuré côté serveur." };
    }

    // Signature du state pour vérifier au retour : encode societyId + userId + nonce.
    // Le nonce vient de crypto pour éviter la reuse.
    const nonce = randomBytes(16).toString("hex");
    const state = `${societyId}.${context.userId}.${nonce}`;
    const appUrl = env.AUTH_URL ?? "https://app.mygestia.immo";
    const redirectUri = `${appUrl}/api/stripe/connect/callback`;

    const url = buildConnectOAuthUrl(state, redirectUri);

    // Le nonce est conservé côté serveur (cookie httpOnly, 10 min) et exigé
    // au retour : un state forgé ou rejoué sans ce cookie est refusé.
    const cookieStore = await cookies();
    cookieStore.set(STRIPE_CONNECT_NONCE_COOKIE, nonce, stripeConnectNonceCookieOptions());

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Society",
      entityId: societyId,
      details: { action: "stripe_connect_oauth_started" },
    });

    return { success: true, data: { url } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[startStripeConnectOAuth]", error);
    return { success: false, error: "Erreur lors de la préparation de la connexion" };
  }
}

// ─── Déconnexion ───────────────────────────────────────────────────────────

export async function disconnectStripeConnect(societyId: string, password?: string): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "facturation", permission: "write" });
    const reauthError = await verifyUserPassword(context.userId, password);
    if (reauthError) return { success: false, error: reauthError };
    const recentRefusal = await recentAdminRefusal(context.userId, societyId);
    if (recentRefusal) return { success: false, error: recentRefusal };
    const society = await prisma.society.findUnique({
      where: { id: societyId },
      select: { stripeConnectId: true },
    });
    if (!society?.stripeConnectId) {
      return { success: true }; // Idempotent
    }

    const refusal = await planStripe(societyId, context.userId, null);
    if (refusal) return { success: false, error: refusal };
    revalidatePath("/parametres/facturation");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[disconnectStripeConnect]", error);
    return { success: false, error: "Erreur lors de la déconnexion" };
  }
}

// ─── Génération d'un lien de paiement pour une facture ─────────────────────

const TENANT_CREDIT_COVERS_MESSAGE =
  "Le compte du locataire est soldé ou créditeur : son crédit couvre déjà ce reste dû. Imputez ce crédit sur la facture au lieu d'envoyer un lien de paiement.";

export async function createInvoicePaymentLink(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ url: string; sessionId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

    const [invoice, society] = await Promise.all([
      prisma.invoice.findFirst({
        where: { id: invoiceId, societyId },
        select: {
          id: true,
          invoiceNumber: true,
          tenantId: true,
          ...INVOICE_REMAINING_DUE_SELECT,
          payments: { select: { amount: true, reference: true } },
          invoiceType: true,
          status: true,
          stripeCheckoutSessionId: true,
          tenant: { select: { email: true } },
        },
      }),
      prisma.society.findUnique({
        where: { id: societyId },
        select: {
          stripeConnectId: true,
          stripeConnectStatus: true,
          name: true,
        },
      }),
    ]);

    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (!society?.stripeConnectId) {
      return { success: false, error: "Cette société n'a pas connecté son compte Stripe." };
    }
    // Éligibilité d'après le reste dû actualisé (A300, 16/12/2026) : un paiement en
    // ligne antérieur (`stripePaymentPaidAt`) ne bloque plus un nouveau lien quand
    // un rejet de prélèvement a rouvert la facture.
    if (invoice.invoiceType === "AVOIR" || invoice.invoiceType === "QUITTANCE") {
      return { success: false, error: "Ce document ne se règle pas en ligne." };
    }
    if (invoice.status === "ANNULEE" || invoice.status === "BROUILLON" || invoice.status === "IRRECOUVRABLE") {
      return { success: false, error: "Cette facture ne peut plus être payée." };
    }

    const remaining = invoiceRemainingDue(invoice, { basis: "locataire" });
    const amountCents = remaining > UNPAID_EPSILON ? Math.round(remaining * 100) : 0;
    if (!amountCents) {
      // Facture soldée par un autre moyen : l'ancien lien encore ouvert est expiré
      // (montant 0 ⇒ `reuseInvoiceCheckout` expire la session), sans bloquer la réponse.
      if (invoice.stripeCheckoutSessionId) {
        await reuseInvoiceCheckout(society.stripeConnectId, invoice.stripeCheckoutSessionId, invoice.id, 0, {
          recorded: true,
        }).catch((err) => console.warn("[createInvoicePaymentLink] expiration de l'ancien lien", err));
      }
      return { success: false, error: "Cette facture est déjà soldée." };
    }
    if (amountCents < STRIPE_MIN_CHARGE_CENTS) {
      return {
        success: false,
        error: `Le reste dû (${(amountCents / 100).toFixed(2).replace(".", ",")} €) est inférieur au minimum de 0,50 € accepté pour un paiement par carte.`,
      };
    }
    // Crédit du locataire qui couvre déjà ce reste dû (ex. ancien lien carte payé
    // pendant qu'un prélèvement, rejeté depuis, soldait la facture — revue A299) :
    // pas de nouveau lien, le gestionnaire impute le crédit.
    if (invoice.tenantId) {
      const balance = (await computeTenantBalances(societyId, [invoice.tenantId])).get(invoice.tenantId) ?? 0;
      if (balance <= UNPAID_EPSILON) {
        return { success: false, error: TENANT_CREDIT_COVERS_MESSAGE };
      }
    }
    if (invoice.stripeCheckoutSessionId) {
      const sessionId = invoice.stripeCheckoutSessionId;
      // Session déjà enregistrée par le webhook (paiement imputé ou trop-perçu) ?
      const recorded =
        invoice.payments.some((payment) => payment.reference === sessionId) ||
        Boolean(
          invoice.tenantId &&
            (await prisma.tenantBalanceAdjustment.findFirst({
              where: { societyId, tenantId: invoice.tenantId, reference: sessionId },
              select: { id: true },
            }))
        );
      const url = await reuseInvoiceCheckout(society.stripeConnectId, sessionId, invoice.id, amountCents, { recorded });
      if (url) return { success: true, data: { url, sessionId } };
    }

    const appUrl = env.AUTH_URL ?? "https://app.mygestia.immo";
    const description = `Facture ${invoice.invoiceNumber ?? invoice.id} — ${society.name}`;

    const { id: sessionId, url } = await createInvoiceCheckoutSession({
      stripeAccountId: society.stripeConnectId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      tenantEmail: invoice.tenant?.email ?? null,
      amountCents,
      currency: "eur",
      description,
      successUrl: `${appUrl}/portal/paiement-success?invoice=${invoice.id}`,
      cancelUrl: `${appUrl}/portal/paiement-annule?invoice=${invoice.id}`,
    });

    const saved = await prisma.$transaction(async tx => {
      const current = await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Society" WHERE id=${societyId} AND "stripeConnectId"=${society.stripeConnectId} FOR UPDATE`;
      if (!current.length) return false;
      await tx.invoice.update({
        where: { id: invoice.id, societyId },
        data: { stripeCheckoutSessionId: sessionId, stripePaymentUrl: url },
      });
      return true;
    });
    if (!saved) return {success:false,error:"Le compte Stripe a changé. Rechargez la facture."};

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoice.id,
      details: { action: "stripe_payment_link_created", amount: remaining },
    });

    revalidatePath(`/facturation/${invoice.id}`);

    return { success: true, data: { url, sessionId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createInvoicePaymentLink]", error);
    return {
      success: false,
      error: stripeErrorMessage(error, "Erreur lors de la création du lien de paiement."),
    };
  }
}

export async function cancelStripeRequest(societyId: string, request: string, password: string) {
  const { userId } = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "facturation", permission: "write" });
  if (!request || typeof password !== "string" || await verifyUserPassword(userId, password)) return false;
  const result = await prisma.society.updateMany({ where: { id: societyId, stripePendingRequest: request }, data: clearStripe });
  if (result.count) await createAuditLog({ societyId, userId, entity: "Society", entityId: societyId, action: "UPDATE", details: { event: "STRIPE_CANCELLED" } });
  revalidatePath("/parametres/facturation");
  return !!result.count;
}
