import type { SubscriptionFiscal } from "./subscription-vat";
import Stripe from "stripe";
import { env } from "@/lib/env";

function getStripeClient(): Stripe {
  const key = env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error("STRIPE_SECRET_KEY est requis");
  }
  return new Stripe(key, {
    apiVersion: "2026-02-25.clover",
    typescript: true,
    // Appels bornés (relecture R14) : 20 s par essai et 1 seul nouvel essai, au lieu de
    // 80 s par défaut. La réservation « changement d'abonnement en cours »
    // (`RESERVATION_TTL_MS`, src/lib/society-subscription.ts) dépasse ainsi la durée
    // maximale d'un changement.
    timeout: 20_000,
    maxNetworkRetries: 1,
  });
}

/** Stripe client — initialisé paresseusement pour ne pas bloquer le build sans clé */
let _stripe: Stripe | null = null;
export function getStripe(): Stripe {
  if (!_stripe) _stripe = getStripeClient();
  return _stripe;
}

// ─── Plans et tarification ─────────────────────────────────────────────────

export const PLANS = {
  STARTER: {
    name: "Starter",
    maxLots: 20,
    maxSocieties: 1,
    maxUsers: 2,
    features: [
      "Gestion de patrimoine",
      "Dataroom avec invitations",
      "Baux et locataires",
      "Facturation",
      "Tableau de bord",
    ],
  },
  PRO: {
    name: "Pro",
    maxLots: 50,
    maxSocieties: 3,
    maxUsers: 5,
    features: [
      "Tout Starter +",
      "Dataroom avancée : signature de confidentialité par code, lecture protégée",
      "Comptabilite complete",
      "Connexion bancaire",
      "Relances automatiques",
      "Export FEC",
      "Portail locataire",
    ],
  },
  ENTERPRISE: {
    name: "Enterprise",
    maxLots: -1, // illimite
    maxSocieties: -1,
    maxUsers: -1,
    features: [
      "Tout Pro +",
      "Dataroom investisseurs : indicateurs financiers et comparaison des offres",
      "Lots et societes illimites",
      "Signature electronique",
      "Import IA de documents",
      "Support prioritaire",
      "API access",
    ],
  },
} as const;

export type PlanId = keyof typeof PLANS;

export function getPlanLimits(planId: PlanId) {
  return PLANS[planId];
}

// ─── Price mapping ─────────────────────────────────────────────────────────

export const PRICE_IDS = {
  STARTER: {
    monthly: env.STRIPE_PRICE_STARTER_MONTHLY ?? env.STRIPE_PRICE_ID_STARTER_MONTHLY ?? "",
    yearly: env.STRIPE_PRICE_STARTER_YEARLY ?? env.STRIPE_PRICE_ID_STARTER_YEARLY ?? "",
  },
  PRO: {
    monthly: env.STRIPE_PRICE_PRO_MONTHLY ?? env.STRIPE_PRICE_ID_PRO_MONTHLY ?? "",
    yearly: env.STRIPE_PRICE_PRO_YEARLY ?? env.STRIPE_PRICE_ID_PRO_YEARLY ?? "",
  },
  ENTERPRISE: {
    monthly: env.STRIPE_PRICE_ENTERPRISE_MONTHLY ?? env.STRIPE_PRICE_ID_ENTERPRISE_MONTHLY ?? "",
    yearly: env.STRIPE_PRICE_ENTERPRISE_YEARLY ?? env.STRIPE_PRICE_ID_ENTERPRISE_YEARLY ?? "",
  },
} as const;

/** Retrouve le planId a partir d'un Stripe priceId */
export function planIdFromPriceId(priceId: string): PlanId | null {
  for (const [plan, prices] of Object.entries(PRICE_IDS)) {
    if (prices.monthly === priceId || prices.yearly === priceId) {
      return plan as PlanId;
    }
  }
  return null;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Expire les sessions Checkout encore ouvertes de la société (relecture adverse de
 * A304, « deux onglets ») : une seule session payable à la fois. Sans cela, deux
 * onglets ouverts sur deux formules pouvaient chacun aboutir à un abonnement facturé.
 * Lecture bornée aux sessions des dernières 24 h (durée de vie d'une session).
 */
export async function expireOpenCheckoutSessions(societyId: string, customerId: string): Promise<number> {
  const stripe = getStripe();
  const since = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
  let expired = 0;
  let startingAfter: string | undefined;
  // Seconde relecture adverse : lecture limitée au client de la société et paginée
  // (au plus 10 pages de 100 — au-delà, c'est une anomalie, signalée par l'erreur).
  for (let page = 0; page < 10; page++) {
    const open = await stripe.checkout.sessions.list({
      status: "open",
      customer: customerId,
      created: { gte: since },
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    const sessions = open?.data ?? [];
    for (const session of sessions) {
      if (session.metadata?.societyId && session.metadata.societyId !== societyId) continue;
      await stripe.checkout.sessions.expire(session.id);
      expired++;
    }
    if (!open?.has_more || sessions.length === 0) return expired;
    startingAfter = sessions[sessions.length - 1].id;
  }
  throw new Error("Trop de sessions Checkout ouvertes pour ce client Stripe");
}

export async function createCheckoutSession(params: {
  societyId: string;
  userId: string;
  priceId: string;
  planId: string;
  successUrl: string;
  cancelUrl: string;
  trialDays?: number;
  /** Fin de l'essai en cours conservée (jours restants) — prioritaire sur trialDays. */
  trialEnd?: Date | null;
  /** Client Stripe de la société, toujours créé avant le Checkout (seconde relecture adverse). */
  stripeCustomerId: string;
  fiscal: SubscriptionFiscal;
  address: Stripe.AddressParam;
}): Promise<string> {
  const { fiscal } = params;
  const [rate, customer] = await Promise.all([
    getStripe().taxRates.retrieve(fiscal.rate),
    getStripe().customers.retrieve(params.stripeCustomerId),
  ]);
  if (!rate.active || rate.inclusive || rate.percentage !== fiscal.percent ||
      rate.country !== (fiscal.percent === 20 ? "FR" : "RE") ||
      customer.deleted || customer.tax_exempt !== "none" ||
      (customer.metadata.societyId && customer.metadata.societyId !== params.societyId))
    throw new Error("TVA du client ou taux Stripe à vérifier");
  await expireOpenCheckoutSessions(params.societyId, params.stripeCustomerId);
  // Le titulaire et son établissement proviennent de la fiche déclarée, pas de la carte.
  await getStripe().customers.update(params.stripeCustomerId, { address: params.address });
  const trial = params.trialEnd
    ? { trial_end: Math.floor(params.trialEnd.getTime() / 1000) }
    : params.trialDays && params.trialDays > 0
      ? { trial_period_days: params.trialDays }
      : {};
  const session = await getStripe().checkout.sessions.create({
    mode: "subscription",
    automatic_tax: { enabled: false },
    billing_address_collection: "auto",
    customer_update: { address: "never" },
    payment_method_types: ["card"],
    line_items: [{ price: params.priceId, quantity: 1 }],
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
    customer: params.stripeCustomerId,
    subscription_data: {
      ...trial,
      default_tax_rates: [fiscal.rate],
      metadata: {
        fiscalPayer: fiscal.payer,
        fiscalPostalCode: fiscal.zip,
        fiscalSiret: fiscal.siret,
        fiscalDeclaredAt: new Date().toISOString(),
        societyId: params.societyId,
        userId: params.userId,
        planId: params.planId,
      },
    },
    metadata: {
      societyId: params.societyId,
      userId: params.userId,
      planId: params.planId,
    },
    allow_promotion_codes: true,
  });

  return session.url!;
}

/**
 * Portail client Stripe. Si `STRIPE_PORTAL_CONFIGURATION_ID` est renseigné, le portail
 * s'ouvre avec cette configuration — à créer dans le tableau de bord Stripe (Paramètres
 * › Facturation › Portail client) avec « Changer de formule » DÉSACTIVÉ : un changement
 * fait dans le portail échapperait au contrôle des conséquences (A305). Sans la
 * variable, la configuration par défaut du compte Stripe s'applique : y vérifier que le
 * changement de formule est désactivé.
 */
export async function createCustomerPortalSession(params: {
  customerId: string;
  returnUrl: string;
}): Promise<string> {
  const configuration = env.STRIPE_PORTAL_CONFIGURATION_ID?.trim();
  // Sans configuration dédiée, Stripe ouvre le portail par défaut, où « Changer de
  // formule » peut être actif et contourner le contrôle du quota (relecture R12,
  // point 3). Signalé, jamais bloquant ; le webhook alerte en cas de dépassement.
  if (!configuration && process.env.NODE_ENV === "production") {
    console.warn("[stripe] STRIPE_PORTAL_CONFIGURATION_ID absent : portail Stripe par défaut ouvert. Vérifiez que « Changer de formule » y est désactivé.");
  }
  const session = await getStripe().billingPortal.sessions.create({
    customer: params.customerId,
    return_url: params.returnUrl,
    ...(configuration ? { configuration } : {}),
  });
  return session.url;
}

export async function getSubscription(subscriptionId: string) {
  return getStripe().subscriptions.retrieve(subscriptionId);
}

export async function cancelSubscription(subscriptionId: string) {
  return getStripe().subscriptions.update(subscriptionId, {
    cancel_at_period_end: true,
  });
}
