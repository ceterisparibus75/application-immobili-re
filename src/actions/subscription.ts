"use server";

import { subscriptionFiscalProfile, type Declaration } from "@/lib/subscription-vat";
import { isDemoSociety } from "@/lib/demo-society";
import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createCheckoutSession, createCustomerPortalSession, expireOpenCheckoutSessions, getStripe, PLANS, PRICE_IDS, planIdFromPriceId } from "@/lib/stripe";
import {
  computeNewSubscriptionImpact,
  computePlanChangeImpact,
  getEffectivePlan,
  isSocietyBillingExempt,
  type PlanChangeImpact,
} from "@/lib/plan-limits";
import { hasContractInProgress, loadOwnerScopeForSociety } from "@/lib/subscription-coverage";
import {
  assertNoBillingChangeInProgress,
  BillingChangeInProgressError,
  lockOwnerBilling,
  leaveBillingChangeToWebhook,
  releaseBillingChange,
  reserveBillingChange,
  billingOwnerKey,
  type BillingReservation,
} from "@/lib/society-subscription";
import {
  isBillableStripeStatus,
  isEndedStripeStatus,
  stripeSubscriptionState,
  subscriptionStateChanged,
  mapStripeSubscriptionStatus,
} from "@/lib/stripe-subscription-state";
import { decideSubscriptionEvent, needsCurrentSubscriptionCheck } from "@/lib/stripe-subscription-events";

const PLAN_RANK: Record<string, number> = { STARTER: 0, PRO: 1, ENTERPRISE: 2 };

/**
 * Contrat payant en cours (A304, A307) : un abonnement Stripe est lié ET il n'est pas
 * résilié. Un essai implicite, un essai expiré ou un contrat résilié n'en sont pas :
 * la formule (même identique) se souscrit alors par une nouvelle session de paiement.
 */
function hasLivePaidContract(sub: { stripeSubscriptionId: string | null; status: string } | null | undefined): boolean {
  return Boolean(sub?.stripeSubscriptionId) && sub?.status !== "CANCELED";
}
import type { ActionResult } from "@/actions/society";
import type { PlanId } from "@/lib/stripe";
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
    const state = stripeSubscriptionState(stripeSub, subscription.planId ?? "STARTER");

    // A308 : les dates (fin de période, fin d'essai, résiliation prévue) entrent dans la
    // comparaison — une échéance ou une résiliation relue chez Stripe est enregistrée et
    // ne disparaît plus si Stripe ne répond pas à la consultation suivante.
    if (subscriptionStateChanged(subscription, state)) {
      // Écriture conditionnelle : si un webhook a remplacé l'abonnement courant entre la
      // lecture et l'écriture, l'état de l'ancien abonnement n'est pas recopié.
      const result = await prisma.subscription.updateMany({
        where: { id: subscription.id, stripeSubscriptionId: subscription.stripeSubscriptionId },
        data: {
          planId: state.planId,
          status: state.status,
          ...(state.stripePriceId ? { stripePriceId: state.stripePriceId } : {}),
          currentPeriodEnd: state.currentPeriodEnd,
          trialEnd: state.trialEnd,
          cancelAt: state.cancelAt,
        },
      });
      if ((result?.count ?? 0) > 0) await invalidateApiAccessCache(); // contrôle d'offre de l'API publique
    }

    return {
      planId: state.planId,
      status: state.status,
      currentPeriodEnd: state.currentPeriodEnd,
      trialEnd: state.trialEnd,
      cancelAt: state.cancelAt,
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
  /** Contrat payant en cours (abonnement Stripe lié et non résilié) — A304, A307. */
  hasLivePaidSubscription: boolean;
  /**
   * Couverture par l'abonnement du propriétaire (modèle « un abonnement par
   * propriétaire », 16/12/2026). `limits` et `features` sont ceux de la formule qui
   * s'applique à la société (celle du propriétaire si elle est couverte).
   * `billingSocietyName` n'est rendu qu'à un membre de la société de facturation.
   */
  ownerCoverage: {
    covered: boolean;
    planName: string | null;
    isBillingSociety: boolean;
    billingSocietyName: string | null;
    /** Nombre de sociétés couvertes par la formule (-1 : illimité, 0 : aucun abonnement). */
    quota: number;
    coveredCount: number;
    ownedCount: number;
    /** Un abonnement est déjà en cours sur une autre société du propriétaire : pas de second abonnement ici. */
    ownerHasOtherSubscription: boolean;
  } | null;
  usage: { users: number; lots: number };
  isExempt: boolean;
  /** Société de démonstration : aucune souscription possible (boutons masqués). */
  isDemo: boolean;
}>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "dashboard", permission: "read" });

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

    // Un contrat propre en cours (même impayé) reste affiché tel quel : son statut prime.
    const hasLivePaidSubscription = hasLivePaidContract(
      subscription ? { stripeSubscriptionId: subscription.stripeSubscriptionId, status } : null
    );
    const demo = await isDemoSociety(societyId);

    let ownerCoverage: {
      covered: boolean;
      planName: string | null;
      isBillingSociety: boolean;
      billingSocietyName: string | null;
      quota: number;
      coveredCount: number;
      ownedCount: number;
      ownerHasOtherSubscription: boolean;
    } | null = null;
    if (!exempt && !demo) {
      const scope = await loadOwnerScopeForSociety(societyId);
      if (scope) {
        const { coverage } = scope;
        const billing = scope.societies.find((s) => s.id === coverage.billingSocietyId) ?? null;
        const viewerIsMember = billing
          ? await prisma.userSociety.findFirst({
              where: { userId: context.userId, societyId: billing.id },
              select: { societyId: true },
            })
          : null;
        ownerCoverage = {
          covered: coverage.coveredIds.has(societyId),
          planName: coverage.planId ? PLANS[coverage.planId].name : null,
          isBillingSociety: coverage.billingSocietyId === societyId,
          billingSocietyName: viewerIsMember ? billing?.name ?? null : null,
          quota: coverage.quota,
          coveredCount: coverage.coveredIds.size,
          ownedCount: scope.societies.length,
          ownerHasOtherSubscription: scope.societies.some((s) => s.id !== societyId && hasContractInProgress(s.subscription)),
        };
      }
    }

    // Formule qui s'applique à la société (limites et fonctions affichées).
    const plan = PLANS[exempt || demo ? planId : await getEffectivePlan(societyId)];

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
        hasLivePaidSubscription,
        ownerCoverage,
        usage: { users: userCount, lots: lotCount },
        isExempt: exempt,
        isDemo: demo,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getSubscription]", error);
    return { success: false, error: "Erreur lors de la récupération de l'abonnement" };
  }
}

const DEMO_SUBSCRIPTION_REFUSED =
  "La société de démonstration ne se souscrit pas : choisissez votre société réelle pour gérer l'abonnement.";

// ─── Relecture Stripe avant toute nouvelle souscription (relecture adverse, B1) ───

type LocalSubscriptionRow = {
  id: string;
  societyId: string;
  status: string;
  planId: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  trialUsed: boolean;
  trialEnd: Date | null;
};

type StripeSub = Awaited<ReturnType<ReturnType<typeof getStripe>["subscriptions"]["retrieve"]>>;

/**
 * Abonnement Stripe encore facturable ou susceptible de reprendre (actif, en essai,
 * impayé, en retard, suspendu) pour la société : l'abonnement enregistré d'abord, puis
 * tous les abonnements de son client Stripe (`status: "all"`). Une ligne CANCELED en
 * base ne prouve rien (Stripe injoignable, webhook manqué) : seul Stripe fait foi.
 * Toute erreur Stripe remonte — l'appelant refuse alors d'ouvrir un paiement.
 */
async function findBillableStripeSubscription(row: LocalSubscriptionRow): Promise<StripeSub | null> {
  const stripe = getStripe();
  if (row.stripeSubscriptionId) {
    try {
      const stored = await stripe.subscriptions.retrieve(row.stripeSubscriptionId);
      if (isBillableStripeStatus(stored.status)) return stored;
    } catch (error) {
      // Abonnement inconnu chez Stripe : rien de facturable de ce côté ; autre erreur : on remonte.
      if ((error as { code?: unknown })?.code !== "resource_missing") throw error;
    }
  }
  if (row.stripeCustomerId) {
    const list = await stripe.subscriptions.list({ customer: row.stripeCustomerId, status: "all", limit: 100 });
    const billable = (list.data ?? [])
      .filter((sub) => isBillableStripeStatus(sub.status))
      .filter((sub) => !sub.metadata?.societyId || sub.metadata.societyId === row.societyId)
      .sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
    if (billable[0]) return billable[0] as unknown as StripeSub;

    // Complément (seconde relecture adverse) : sessions Checkout payées récemment pour
    // ce client — un abonnement qu'elles ont créé n'est peut-être pas encore listé.
    const since = Math.floor(Date.now() / 1000) - CHECKOUT_SESSION_LIFETIME_S;
    const sessions = await stripe.checkout.sessions.list({
      customer: row.stripeCustomerId,
      status: "complete",
      created: { gte: since },
      limit: 100,
    });
    for (const session of sessions?.data ?? []) {
      if (session.metadata?.societyId && session.metadata.societyId !== row.societyId) continue;
      const subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
      if (!subscriptionId) continue;
      const created = await stripe.subscriptions.retrieve(subscriptionId);
      if (isBillableStripeStatus(created.status)) return created;
    }
  }
  return null;
}

/** Durée de vie d'une session Checkout (24 h) : fenêtre des sessions relues. */
const CHECKOUT_SESSION_LIFETIME_S = 24 * 60 * 60;

type DbClient = Pick<typeof prisma, "subscription">;

/**
 * Client Stripe de la société, créé et enregistré AVANT le premier Checkout (seconde
 * relecture adverse, B1 résiduel) : sans lui, un Checkout payé dont le webhook n'est pas
 * encore traité restait invisible (aucun client à interroger) et un second onglet
 * ouvrait un second client et un second abonnement.
 *
 * Troisième relecture : l'enregistrement est une écriture VALIDÉE, hors de la
 * transaction du Checkout (un échec du Checkout ne l'annule plus), conditionnelle
 * (`stripeCustomerId: null`) puis relue — le premier client enregistré fait foi. La clé
 * d'idempotence n'accompagne que des paramètres constants (`metadata.societyId`) : un
 * autre administrateur qui réessaie obtient le même client, jamais une erreur
 * d'idempotence ; le nom de la société est complété ensuite (`customers.update`).
 */
async function ensureStripeCustomer(societyId: string, row: LocalSubscriptionRow | null): Promise<LocalSubscriptionRow> {
  if (row?.stripeCustomerId) return row;
  let customerId: string;
  try {
    const customer = await getStripe().customers.create(
      { metadata: { societyId } },
      { idempotencyKey: `mygestia-society-customer-${societyId}` }
    );
    customerId = customer.id;
  } catch (error) {
    // Requête concurrente (double clic) : le client a peut-être été enregistré par l'autre.
    const reread = await prisma.subscription.findUnique({ where: { societyId } });
    if (reread?.stripeCustomerId) return reread;
    throw error;
  }
  if (row) {
    await prisma.subscription.updateMany({ where: { id: row.id, stripeCustomerId: null }, data: { stripeCustomerId: customerId } });
  } else {
    // Aucune ligne (cas ancien) : créée sans accès propre (CANCELED, comme l'absence de
    // ligne), avec le client — l'accès reste décidé par la couverture du propriétaire.
    await prisma.subscription.upsert({
      where: { societyId },
      create: { societyId, status: "CANCELED", trialUsed: true, stripeCustomerId: customerId },
      update: {},
    });
    await prisma.subscription.updateMany({ where: { societyId, stripeCustomerId: null }, data: { stripeCustomerId: customerId } });
  }
  const reread = await prisma.subscription.findUnique({ where: { societyId } });
  if (!reread?.stripeCustomerId) throw new Error("Client Stripe non enregistré");
  if (reread.stripeCustomerId === customerId) {
    // Nom de la société sur la fiche Stripe : complément, jamais bloquant.
    try {
      const society = await prisma.society.findUnique({ where: { id: societyId }, select: { name: true } });
      if (society?.name) await getStripe().customers.update(customerId, { name: society.name });
    } catch (error) {
      console.error("[ensureStripeCustomer] nom du client", error);
    }
  }
  return reread;
}

/**
 * Enregistre en base l'état d'un abonnement Stripe de la société (et le lie s'il est
 * différent de l'abonnement enregistré), avec les mêmes règles que le webhook
 * (`decideSubscriptionEvent`) et une écriture conditionnelle sur l'abonnement lu.
 */
async function linkStripeSubscription(
  row: LocalSubscriptionRow,
  stripeSub: StripeSub,
  options: { db?: DbClient; ownUnpaidOrPaused?: boolean; deferCacheInvalidation?: boolean } = {}
): Promise<boolean> {
  const db = options.db ?? prisma;
  const incoming = { id: stripeSub.id, status: stripeSub.status, created: stripeSub.created };
  let current: { status: string; created: number } | null | undefined;
  if (needsCurrentSubscriptionCheck(row, incoming)) {
    try {
      const stored = await getStripe().subscriptions.retrieve(row.stripeSubscriptionId!);
      current = { status: stored.status, created: stored.created };
    } catch (error) {
      if ((error as { code?: unknown })?.code !== "resource_missing") throw error;
      current = null;
    }
  }
  // Règle dédiée (seconde relecture adverse, point 2) : un abonnement impayé ou suspendu
  // de la société elle-même (metadata.societyId) est lié même si les règles du webhook ne
  // le retiennent pas — sinon la page reproposait « Souscrire » et le refus se répétait.
  const decision = options.ownUnpaidOrPaused ? { apply: true } : decideSubscriptionEvent({ local: row, incoming, current });
  if (!decision.apply) return false;
  const state = stripeSubscriptionState(stripeSub, row.planId ?? "STARTER");
  const customer = typeof stripeSub.customer === "string" ? stripeSub.customer : stripeSub.customer?.id;
  const linkWrite = () => db.subscription.updateMany({
    where: { id: row.id, stripeSubscriptionId: row.stripeSubscriptionId },
    data: {
      stripeSubscriptionId: stripeSub.id,
      ...(customer ? { stripeCustomerId: customer } : {}),
      planId: state.planId,
      status: state.status,
      ...(state.stripePriceId ? { stripePriceId: state.stripePriceId } : {}),
      currentPeriodEnd: state.currentPeriodEnd,
      trialEnd: state.trialEnd,
      cancelAt: state.cancelAt,
      ...(stripeSub.trial_end ? { trialUsed: true } : {}),
    },
  });
  const result = await linkWrite();
  // Dans une transaction, l'appelant invalide APRÈS la validation (troisième relecture).
  if ((result?.count ?? 0) > 0 && !options.deferCacheInvalidation) await invalidateApiAccessCache(); // contrôle d'offre de l'API publique
  return (result?.count ?? 0) > 0;
}

/** Stripe impose une fin d'essai au moins 48 h après la création de l'abonnement. */
const MIN_TRIAL_END_MS = 48 * 60 * 60 * 1000;

/**
 * Fin de l'essai implicite en cours conservée à la souscription (relecture adverse,
 * point 5) : les jours d'essai restants ne sont pas perdus. null si l'essai est terminé,
 * lié à Stripe, ou s'achève dans moins de 48 h (paiement immédiat, signalé à l'écran).
 */
function remainingTrialEnd(row: LocalSubscriptionRow | null): Date | null {
  if (!row || row.stripeSubscriptionId || row.status !== "TRIALING" || !row.trialEnd) return null;
  return row.trialEnd.getTime() - Date.now() >= MIN_TRIAL_END_MS ? row.trialEnd : null;
}

// ─── Nouvelle souscription (première, après essai ou après résiliation) ────


const SECOND_SUBSCRIPTION_REFUSED = (societyName: string | null) =>
  `Un abonnement est déjà en cours pour ce compte (${societyName ? `société « ${societyName} »` : "sur une autre société du même propriétaire"}) : un seul abonnement par propriétaire. Pour couvrir davantage de sociétés, changez de formule depuis la société qui porte l'abonnement.`;

async function startNewSubscription(
  userId: string,
  societyId: string,
  planId: PlanId,
  priceId: string,
  declaration?: Declaration
): Promise<ActionResult<PlanChangeOutcome>> {
  // Hors verrou : l'usage de la société doit tenir dans la formule (A305) et le client
  // Stripe est créé et ENREGISTRÉ (B1 résiduel).
  // Plafonds de lots et d'utilisateurs de CHAQUE société que la formule couvrira, pas
  // seulement de la société qui souscrit (audit A533) — même contrôle qu'un changement de formule.
  const usage = await computeNewSubscriptionImpact(societyId, planId, userId);
  if (usage.blocked) return { success: false, error: `Souscription impossible : ${usage.messages.join(" ")}` };

  // Un seul abonnement par propriétaire (16/12/2026) : refus si une autre de ses sociétés
  // porte déjà un contrat en cours (même impayé). Revérifié sous verrou ci-dessous.
  const scope = await loadOwnerScopeForSociety(societyId);
  const otherContract = async () => {
    const other = scope?.societies.find((s) => s.id !== societyId && hasContractInProgress(s.subscription));
    if (!other) return null;
    const member = await prisma.userSociety.findFirst({ where: { userId, societyId: other.id }, select: { societyId: true } });
    return SECOND_SUBSCRIPTION_REFUSED(member ? other.name : null);
  };
  const refusal = await otherContract();
  if (refusal) return { success: false, error: refusal };

  const identity = await prisma.society.findUnique({
    where: { id: societyId },
    select: { addressLine1: true, addressLine2: true, city: true, siret: true, legalForm: true, postalCode: true, country: true, vatNumber: true, updatedAt: true },
  });
  const result = await subscriptionFiscalProfile(identity, declaration);
  if (!result.fiscal || !identity) return { success: false, error: result.error ?? "Profil fiscal indisponible." };

  try {
    await ensureStripeCustomer(societyId, await prisma.subscription.findUnique({ where: { societyId } }));
  } catch (error) {
    console.error("[startNewSubscription] client Stripe", error);
    return { success: false, error: STRIPE_CHECK_FAILED };
  }

  const otherSocietyIds = (scope?.societies ?? []).map((s) => s.id).filter((id) => id !== societyId);

  // Relecture R13 : la vérification Stripe et l'ouverture du paiement ne se font plus dans
  // une transaction ouverte. Sous le verrou de facturation du propriétaire, transaction
  // COURTE : contrôles en base et réservation « changement en cours » ; deux clics
  // simultanés, ou deux sociétés du même propriétaire, sont ainsi sérialisés (le second
  // voit la réservation). Elle est retirée après l'ouverture du paiement.
  const ownerKey = billingOwnerKey(societyId, scope?.ownerId);
  const prepared = await prisma.$transaction(
    async (tx): Promise<{ error: string } | { existingSub: LocalSubscriptionRow & { stripeCustomerId: string }; others: LocalSubscriptionRow[]; reservation: BillingReservation }> => {
      await lockOwnerBilling(tx, ownerKey);
      await assertNoBillingChangeInProgress(tx, ownerKey);
      const existingSub = await tx.subscription.findUnique({ where: { societyId } });
      if (!existingSub?.stripeCustomerId) return { error: STRIPE_CHECK_FAILED };

      // Autres sociétés du propriétaire, relues sous verrou : contrat en cours en base.
      const others = otherSocietyIds.length > 0
        ? ((await tx.subscription.findMany({ where: { societyId: { in: otherSocietyIds } } })) ?? [])
        : [];
      for (const other of others) {
        if (hasContractInProgress(other)) {
          const owned = scope?.societies.find((s) => s.id === other.societyId) ?? null;
          const member = owned ? await tx.userSociety.findFirst({ where: { userId, societyId: owned.id }, select: { societyId: true } }) : null;
          return { error: SECOND_SUBSCRIPTION_REFUSED(member ? owned?.name ?? null : null) };
        }
      }
      const reservation = await reserveBillingChange(tx, ownerKey);
      return { existingSub: existingSub as LocalSubscriptionRow & { stripeCustomerId: string }, others, reservation };
    },
    { maxWait: 5_000, timeout: 15_000 }
  );
  if ("error" in prepared) return { success: false, error: prepared.error };
  const { existingSub, others, reservation } = prepared;

  try {
    // Abonnement encore facturable chez Stripe (webhook pas encore traité), pour les
    // autres sociétés du propriétaire puis pour celle-ci.
    let billable: StripeSub | null;
    try {
      for (const other of others) {
        if (other.stripeCustomerId && (await findBillableStripeSubscription(other))) {
          return { success: false, error: SECOND_SUBSCRIPTION_REFUSED(null) };
        }
      }
      // B1 : un abonnement encore facturable chez Stripe interdit tout nouveau paiement.
      billable = await findBillableStripeSubscription(existingSub);
    } catch (error) {
      console.error("[startNewSubscription] vérification Stripe impossible", error);
      return { success: false, error: STRIPE_CHECK_FAILED };
    }
    if (billable) {
      const ownUnpaidOrPaused =
        (billable.status === "unpaid" || billable.status === "paused") &&
        (billable.metadata?.societyId === societyId || billable.id === existingSub.stripeSubscriptionId);
      const linked = await linkStripeSubscription(existingSub, billable, { ownUnpaidOrPaused }).catch((error) => {
        console.error("[startNewSubscription] resynchronisation", error);
        return false;
      });
      if (billable.status === "unpaid" || billable.status === "paused") {
        return {
          success: false,
          error: `Un abonnement Stripe ${billable.status === "paused" ? "suspendu" : "impayé"} existe encore pour cette société : aucun nouveau paiement n'a été ouvert. Régularisez-le depuis « Gérer la facturation »${linked ? " (la page a été mise à jour)" : ""}.`,
        };
      }
      return {
        success: false,
        error: linked
          ? "Un abonnement Stripe est encore en cours pour cette société : aucun nouveau paiement n'a été ouvert. La page a été mise à jour ; utilisez « Changer de plan » ou « Gérer la facturation »."
          : "Un abonnement Stripe est encore en cours pour cette société : aucun nouveau paiement n'a été ouvert. Consultez-le depuis « Gérer la facturation ».",
      };
    }

    // Une seule session payable à la fois pour tout le propriétaire : les sessions
    // ouvertes depuis ses autres sociétés sont expirées.
    for (const other of others) {
      if (other.stripeCustomerId) await expireOpenCheckoutSessions(other.societyId, other.stripeCustomerId);
    }

    const trialEnd = remainingTrialEnd(existingSub);
    const trialDays = existingSub.trialUsed ? 0 : 14;
    const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
    const latest = await prisma.society.findUnique({ where: { id: societyId }, select: { updatedAt: true } });
    if (latest?.updatedAt.getTime() !== identity.updatedAt.getTime())
      return { success: false, error: "La fiche du payeur a changé. Vérifiez les données fiscales." };
    const url = await createCheckoutSession({
      fiscal: result.fiscal,
      address: {
        line1: identity.addressLine1,
        line2: identity.addressLine2 ?? "",
        city: identity.city,
        postal_code: result.fiscal.zip,
        country: result.fiscal.payer.endsWith("_RE") ? "RE" : "FR",
      },
      societyId,
      userId,
      priceId,
      planId,
      // {CHECKOUT_SESSION_ID} : Stripe le remplace ; le retour relit CETTE session.
      successUrl: `${baseUrl}/compte/abonnement?success=true&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${baseUrl}/compte/abonnement?canceled=true`,
      trialDays,
      trialEnd,
      stripeCustomerId: existingSub.stripeCustomerId,
    });
    return { success: true, data: { url } };
  } finally {
    await releaseBillingChange(prisma, reservation);
  }
}

/** Résultat d'une souscription ou d'un changement de formule (`notice` : information à afficher). */
type PlanChangeOutcome = { url?: string; updated?: boolean; notice?: string };

/** Stripe a appliqué le changement mais la base n'a pas pu être mise à jour tout de suite (le webhook écrira le nouvel état). */
const STRIPE_CHANGED_DISPLAY_PENDING = "Votre formule a été modifiée chez Stripe ; l'affichage sera mis à jour sous peu.";

const STRIPE_CHECK_FAILED =
  "Impossible de vérifier vos abonnements auprès de Stripe pour le moment : aucun paiement n'a été ouvert. Réessayez dans quelques minutes.";

/** Formule actuelle : déduite du prix Stripe enregistré, sinon de la fiche (source unique : impact ET montée/rétrogradation). */
function currentPlanOf(sub: { stripePriceId: string | null; planId: string }, stripePriceId?: string | null): PlanId {
  const price = stripePriceId ?? sub.stripePriceId;
  return ((price ? planIdFromPriceId(price) : null) ?? sub.planId) as PlanId;
}

function planChangeRefusal(impact: PlanChangeImpact): string {
  return `Rétrogradation impossible : ${impact.messages.join(" ")} Réduisez d'abord votre utilisation, ou conservez la formule actuelle.`;
}

// ─── Conséquences d'un changement de formule (A305, règle 6 du 16/12/2026) ───

/**
 * Calcule, sans rien modifier ni appeler Stripe, les conséquences du passage à
 * `planId` : sociétés du propriétaire qui ne seraient plus couvertes, lots et
 * utilisateurs au-delà des limites. Une rétrogradation qui dépasse le quota est
 * refusée ; `changeSubscriptionPlan` refait le calcul.
 */
export async function previewPlanChange(
  societyId: string,
  planId: PlanId
): Promise<ActionResult<PlanChangeImpact>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "read" });
    if (await isSocietyBillingExempt(societyId)) {
      return { success: false, error: "Cette société fait partie du groupe mandataire et n'est pas soumise à la facturation du site." };
    }
    if (await isDemoSociety(societyId)) {
      return { success: false, error: DEMO_SUBSCRIPTION_REFUSED };
    }
    if (!PLANS[planId]) return { success: false, error: "Formule inconnue." };

    const existingSub = await prisma.subscription.findUnique({ where: { societyId } });
    if (!existingSub || !hasLivePaidContract(existingSub)) {
      // Nouvelle souscription : sociétés qui resteront en lecture seule annoncées avant
      // le paiement (formule trop petite autorisée, décision du 16/12/2026).
      return { success: true, data: await computeNewSubscriptionImpact(societyId, planId, context.userId) };
    }
    const impact = await computePlanChangeImpact(societyId, planId, context.userId);
    return { success: true, data: impact };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[previewPlanChange]", error);
    return { success: false, error: "Impossible de calculer les conséquences du changement de formule." };
  }
}

// ─── Changer de plan (upgrade ou downgrade avec prorata) ───────────────────

export async function changeSubscriptionPlan(
  societyId: string,
  planId: PlanId,
  billingPeriod: "monthly" | "yearly",
  declaration?: Declaration
): Promise<ActionResult<PlanChangeOutcome>> {
  try {
    // Souscrire ou changer d'offre engage la société : réservé aux administrateurs.
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });

    if (await isSocietyBillingExempt(societyId)) {
      return { success: false, error: "Cette société fait partie du groupe mandataire et n'est pas soumise à la facturation du site." };
    }
    if (await isDemoSociety(societyId)) {
      return { success: false, error: DEMO_SUBSCRIPTION_REFUSED };
    }

    const priceId = PRICE_IDS[planId]?.[billingPeriod];
    if (!priceId || priceId.trim() === "") {
      return { success: false, error: `L'offre ${PLANS[planId]?.name ?? planId} (${billingPeriod === "yearly" ? "annuelle" : "mensuelle"}) n'est pas encore configurée. Contactez le support.` };
    }

    const existingSub = await prisma.subscription.findUnique({ where: { societyId } });

    // Pas de contrat payant en cours (essai, essai expiré, contrat résilié) → nouvelle
    // souscription par Checkout, même pour la formule déjà inscrite (A304, A307).
    if (!existingSub || !hasLivePaidContract(existingSub)) {
      return await startNewSubscription(context.userId, societyId, planId, priceId, declaration);
    }

    // Contrat Stripe existant → mise à jour directe avec prorata
    const stripeSub = await getStripe().subscriptions.retrieve(existingSub.stripeSubscriptionId!);
    // Contrat résilié chez Stripe alors que la base n'est pas encore à jour (webhook en
    // retard) : il ne se modifie plus, on en souscrit un nouveau (A307).
    if (isEndedStripeStatus(stripeSub.status)) {
      return await startNewSubscription(context.userId, societyId, planId, priceId, declaration);
    }
    // État relu chez Stripe enregistré AVANT de calculer les conséquences (audit A534) :
    // un paiement régularisé, ou un changement fait ailleurs, dont le webhook n'est pas
    // encore arrivé ne doit pas fausser le contrôle des plafonds. Écriture conditionnelle
    // (un webhook qui a remplacé l'abonnement, ou l'a passé à CANCELED, entre-temps n'est
    // pas écrasé).
    const remoteState = stripeSubscriptionState(stripeSub, existingSub.planId);
    if (subscriptionStateChanged(existingSub, remoteState)) {
      await prisma.subscription.updateMany({
        where: { id: existingSub.id, stripeSubscriptionId: existingSub.stripeSubscriptionId, status: { not: "CANCELED" } },
        data: {
          planId: remoteState.planId,
          status: remoteState.status,
          ...(remoteState.stripePriceId ? { stripePriceId: remoteState.stripePriceId } : {}),
          currentPeriodEnd: remoteState.currentPeriodEnd,
          trialEnd: remoteState.trialEnd,
          cancelAt: remoteState.cancelAt,
        },
      });
    }
    const currentItem = stripeSub.items.data[0];

    if (!currentItem) {
      return { success: false, error: "Abonnement Stripe invalide. Contactez le support." };
    }

    if (currentItem.price.id === priceId) {
      return { success: false, error: "Vous êtes déjà sur ce plan avec cette fréquence de facturation." };
    }

    // Relecture R13 : aucune transaction n'est tenue pendant les appels Stripe (pool de
    // connexions). Sous le verrou de facturation du propriétaire, dans une transaction
    // COURTE, les conséquences sont calculées avec cette transaction et une réservation
    // « changement en cours » est posée ; la création ou le rattachement de société, l'ajout
    // de lots ou d'utilisateurs et un second changement la voient et sont refusés tout de
    // suite. Elle est retirée après l'appel Stripe (sauf Stripe modifié sans base à jour).
    const owner = await prisma.society.findUnique({ where: { id: societyId }, select: { ownerId: true } });
    const ownerKey = billingOwnerKey(societyId, owner?.ownerId);
    const currentPlanId = currentPlanOf(existingSub, currentItem.price.id);
    const prepared = await prisma.$transaction(
      async (tx): Promise<{ refusal: string } | { reservation: BillingReservation }> => {
        await lockOwnerBilling(tx, ownerKey);
        await assertNoBillingChangeInProgress(tx, ownerKey);
        // Règle 6 (16/12/2026) : conséquences calculées AVANT tout appel de modification —
        // sociétés du propriétaire qui ne seraient plus couvertes, lots et utilisateurs
        // au-delà des limites. Toute conséquence bloque (jamais de suspension silencieuse).
        const impact = await computePlanChangeImpact(societyId, planId, context.userId, tx);
        if (impact.blocked) return { refusal: planChangeRefusal(impact) };
        return { reservation: await reserveBillingChange(tx, ownerKey) };
      },
      { maxWait: 5_000, timeout: 15_000 }
    );
    if ("refusal" in prepared) return { success: false, error: prepared.refusal };
    const { reservation } = prepared;

    // Relecture R14 (point 2) : dès que Stripe a accepté la modification, toute erreur
    // qui suit (relecture, métadonnées, écriture en base) donne le message d'information
    // et la réservation n'est PAS retirée — elle reste jusqu'au webhook (qui la retire
    // après avoir écrit le nouvel état) ou jusqu'à son expiration : aucune création de
    // société ne se glisse entre-temps sur l'ancienne formule.
    let stripeChanged = false;
    let leaveToWebhook = false;
    try {
      const rates = stripeSub.default_tax_rates;
      const profile = stripeSub.metadata?.fiscalPayer;
      const expected = profile === "PRO_FR" ? 20 : 8.5;
      if (stripeSub.automatic_tax?.enabled || stripeSub.items.data.length !== 1 || currentItem.tax_rates?.length ||
          rates?.length !== 1 || rates[0].inclusive || !rates[0].active ||
          !(rates[0].percentage === 20 && rates[0].country === "FR" || rates[0].percentage === 8.5 && rates[0].country === "RE") ||
          (profile && (!["PRO_FR","PRO_RE","PART_FR","PART_RE"].includes(profile) || rates[0].percentage !== expected)))
        return { success: false, error: "TVA du contrat à vérifier par le support avant tout changement." };
      // always_invoice : Stripe émet immédiatement une facture proratisée
      // → upgrade : tente de débiter la différence immédiatement (peut nécessiter 3DS)
      // → downgrade : émet un avoir créditeur appliqué à la prochaine facture (pas de débit)
      //
      // Upgrade : payment_behavior "pending_if_incomplete" — le nouveau prix
      // n'est appliqué qu'une fois la facture de prorata payée. Sans cela, un
      // paiement en échec laissait l'abonnement sur l'offre supérieure.
      // Stripe n'accepte pas `metadata` avec une mise à jour en attente : la
      // métadonnée planId est posée après confirmation du paiement.
      // Même source que le calcul des conséquences (prix Stripe actuel).
      const isUpgrade = (PLAN_RANK[planId] ?? 0) > (PLAN_RANK[currentPlanId] ?? 0);
      if (isUpgrade) {
        await getStripe().subscriptions.update(existingSub.stripeSubscriptionId!, {
          items: [{ id: currentItem.id, price: priceId }],
          proration_behavior: "always_invoice",
          payment_behavior: "pending_if_incomplete",
        });
      } else {
        await getStripe().subscriptions.update(existingSub.stripeSubscriptionId!, {
          items: [{ id: currentItem.id, price: priceId }],
          proration_behavior: "always_invoice",
          metadata: { societyId, planId },
        });
      }
      stripeChanged = true;

      // Vérifier le statut de la facture de prorata pour détecter un besoin d'authentification 3DS
      const updatedSub = await getStripe().subscriptions.retrieve(existingSub.stripeSubscriptionId!, {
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
        await getStripe().subscriptions.update(existingSub.stripeSubscriptionId!, {
          metadata: { societyId, planId },
        });
      }

      // Paiement réussi (ou downgrade sans débit) → mettre à jour la DB
      const updatedPriceId = updatedSub.items.data[0]?.price?.id ?? null;
      const resolvedPlanId = (updatedPriceId ? planIdFromPriceId(updatedPriceId) : null) ?? planId;

      const newStatus = mapStripeSubscriptionStatus(updatedSub.status);

      const item = updatedSub.items?.data?.[0];
      const rawItem = item as unknown as Record<string, unknown>;
      const periodEnd = typeof rawItem?.current_period_end === "number"
        ? new Date(rawItem.current_period_end * 1000) : null;

      // Réécriture conditionnelle (aucune transaction pendant l'appel Stripe) : rien n'est
      // écrit si un webhook a remplacé l'abonnement entre-temps, ni sur une fiche que le
      // webhook a passée à CANCELED (résiliation reçue pendant le changement, relecture
      // R14 point 4). Dans ces cas, l'écart est laissé au webhook et à la synchronisation.
      const result = await prisma.subscription.updateMany({
        where: { societyId, stripeSubscriptionId: existingSub.stripeSubscriptionId, status: { not: "CANCELED" } },
        data: {
          planId: resolvedPlanId as "STARTER" | "PRO" | "ENTERPRISE",
          stripePriceId: updatedPriceId,
          status: newStatus as "TRIALING" | "ACTIVE" | "PAST_DUE" | "CANCELED" | "UNPAID" | "INCOMPLETE",
          currentPeriodEnd: periodEnd,
        },
      });
      await invalidateApiAccessCache(); // contrôle d'offre de l'API publique
      if ((result?.count ?? 0) === 0) {
        // Aucune ligne touchée : un webhook a DÉJÀ écrit un état plus récent (abonnement
        // remplacé ou résilié) ; rien n'attend plus le webhook, la réservation est retirée.
        return { success: true, data: { updated: true, notice: STRIPE_CHANGED_DISPLAY_PENDING } };
      }
      return { success: true, data: { updated: true } };
    } catch (error) {
      if (!stripeChanged) throw error;
      console.error("[changeSubscriptionPlan] Stripe modifié, suite en échec", error);
      leaveToWebhook = true;
      await invalidateApiAccessCache().catch(() => undefined);
      return { success: true, data: { updated: true, notice: STRIPE_CHANGED_DISPLAY_PENDING } };
    } finally {
      if (leaveToWebhook) await leaveBillingChangeToWebhook(prisma, reservation, societyId);
      else await releaseBillingChange(prisma, reservation);
    }
  } catch (error) {
    if (error instanceof BillingChangeInProgressError) return { success: false, error: error.message };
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
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });

    const subscription = await prisma.subscription.findUnique({ where: { societyId } });
    if (!subscription) return { success: false, error: "Aucun abonnement trouvé" };
    if (!subscription.stripeSubscriptionId) {
      return { success: false, error: "Pas d'abonnement Stripe à synchroniser" };
    }

    const stripeSub = await getStripe().subscriptions.retrieve(subscription.stripeSubscriptionId);
    // Contrat enregistré terminé chez Stripe (réabonnement dont le webhook n'est pas
    // encore arrivé) : chercher un abonnement facturable plus récent du même client et
    // le lier, au lieu de relire l'ancien (relecture adverse, B1).
    if (isEndedStripeStatus(stripeSub.status) && subscription.stripeCustomerId) {
      const billable = await findBillableStripeSubscription(subscription);
      if (billable && billable.id !== subscription.stripeSubscriptionId) {
        await linkStripeSubscription(subscription, billable);
        const state = stripeSubscriptionState(billable, subscription.planId);
        return { success: true, data: { status: state.status, planId: state.planId } };
      }
    }
    // Traduction commune de l'état Stripe (relecture R15, M2) : statut, formule, prix,
    // période, essai et résiliation programmée (cancel_at, sinon cancel_at_period_end).
    const state = stripeSubscriptionState(stripeSub, subscription.planId);

    // Écriture conditionnelle (seconde relecture adverse, point 4) : si un webhook a lié
    // un autre abonnement entre la lecture et l'écriture, l'ancien n'est pas recopié.
    const written = await prisma.subscription.updateMany({
      where: { id: subscription.id, stripeSubscriptionId: subscription.stripeSubscriptionId },
      data: {
        planId: state.planId,
        status: state.status,
        stripePriceId: state.stripePriceId,
        stripeCustomerId: typeof stripeSub.customer === "string" ? stripeSub.customer : subscription.stripeCustomerId,
        currentPeriodEnd: state.currentPeriodEnd,
        trialEnd: state.trialEnd,
        cancelAt: state.cancelAt,
        ...(state.trialEnd ? { trialUsed: true } : {}),
      },
    });
    if ((written?.count ?? 0) === 0) {
      return { success: false, error: "L'abonnement a changé pendant la synchronisation : actualisez la page." };
    }
    await invalidateApiAccessCache(); // contrôle d'offre de l'API publique

    return { success: true, data: { status: state.status, planId: state.planId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[forceSyncSubscription]", error);
    return { success: false, error: "Erreur lors de la synchronisation Stripe" };
  }
}

// ─── Retour de Checkout : synchroniser l'abonnement créé par CETTE session ──

/**
 * Au retour de Stripe Checkout (`session_id` dans l'adresse), relit la session et
 * enregistre l'abonnement qu'elle a créé (mêmes règles que le webhook). Avant, la page
 * relisait l'abonnement enregistré — l'ancien, résilié, lors d'un réabonnement — et
 * annonçait un succès (relecture adverse, B1).
 */
export async function syncCheckoutSession(
  societyId: string,
  sessionId: string
): Promise<ActionResult<{ status: string; planId: string }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
      return { success: false, error: "Session de paiement invalide." };
    }
    const session = await getStripe().checkout.sessions.retrieve(sessionId);
    if (session.metadata?.societyId !== societyId) {
      return { success: false, error: "Cette session de paiement ne concerne pas la société active." };
    }
    const subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
    if (!subscriptionId) {
      return { success: false, error: "Le paiement n'est pas encore confirmé par Stripe. La page se mettra à jour dès sa confirmation." };
    }
    const row = await prisma.subscription.findUnique({ where: { societyId } });
    if (!row) return { success: false, error: "Aucun abonnement trouvé" };
    const stripeSub = await getStripe().subscriptions.retrieve(subscriptionId);
    await linkStripeSubscription(row, stripeSub);
    const state = stripeSubscriptionState(stripeSub, row.planId);
    return { success: true, data: { status: state.status, planId: state.planId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[syncCheckoutSession]", error);
    return { success: false, error: "Erreur lors de la synchronisation Stripe" };
  }
}

// ─── Ouvrir le portail client Stripe ───────────────────────────────────────

export async function openBillingPortal(
  societyId: string
): Promise<ActionResult<{ url: string }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });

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
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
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
    const unlinked = allSubscriptions.filter((s) => !s.stripeSubscriptionId);

    for (const { societyId } of unlinked) {
      try {
        // Le plus récent des abonnements facturables, sinon le plus récent (seconde
        // relecture adverse) : avec `limit: 1`, un abonnement résilié pouvait être lié.
        const result = await getStripe().subscriptions.search({
          query: `metadata['societyId']:'${societyId}'`,
          limit: 20,
          expand: ["data.customer"],
        });
        const candidates = [...(result.data ?? [])].sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
        const stripeSub = candidates.find((sub) => isBillableStripeStatus(sub.status)) ?? candidates[0];
        if (!stripeSub) continue;

        const priceId = stripeSub.items.data[0]?.price?.id ?? null;
        const planId = (priceId ? planIdFromPriceId(priceId) : null)
          ?? (stripeSub.metadata?.planId as PlanId | undefined)
          ?? "STARTER";

        const newStatus = mapStripeSubscriptionStatus(stripeSub.status);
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

/**
 * Conséquences de la résiliation (règle 4 du 16/12/2026), affichées AVANT validation :
 * sociétés du propriétaire couvertes par cet abonnement qui passeront en lecture seule
 * à la fin de la période payée (données conservées) — nommées si l'utilisateur en est
 * membre, comptées sinon. Rien ne bloque la résiliation.
 */
export async function previewCancellation(societyId: string): Promise<ActionResult<PlanChangeImpact>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "read" });
    const subscription = await prisma.subscription.findUnique({ where: { societyId } });
    if (!subscription?.stripeSubscriptionId) return { success: false, error: "Aucun abonnement actif" };
    const impact = await computePlanChangeImpact(societyId, null, context.userId);
    return { success: true, data: impact };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[previewCancellation]", error);
    return { success: false, error: "Impossible de calculer les conséquences de l'annulation." };
  }
}

/** Résiliation à la fin de la période payée (`cancel_at_period_end`) : l'accès reste ouvert jusque-là. */
export async function cancelCurrentSubscription(
  societyId: string
): Promise<ActionResult> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });

    const subscription = await prisma.subscription.findUnique({
      where: { societyId },
    });

    if (!subscription?.stripeSubscriptionId) {
      return { success: false, error: "Aucun abonnement actif" };
    }

    const updated = await getStripe().subscriptions.update(subscription.stripeSubscriptionId, {
      cancel_at_period_end: true,
    });

    // État renvoyé par Stripe écrit tout de suite (relecture R15, M3) : la résiliation
    // programmée (`cancelAt`) compte aussitôt dans les contrôles de l'état final, sans
    // attendre le webhook. Écriture conditionnelle : rien si un webhook a remplacé
    // l'abonnement ou l'a passé à CANCELED entre-temps. Un échec n'annule pas la
    // résiliation (le webhook écrira l'état).
    try {
      const state = stripeSubscriptionState(updated, subscription.planId);
      await prisma.subscription.updateMany({
        where: { id: subscription.id, stripeSubscriptionId: subscription.stripeSubscriptionId, status: { not: "CANCELED" } },
        data: {
          planId: state.planId,
          status: state.status,
          ...(state.stripePriceId ? { stripePriceId: state.stripePriceId } : {}),
          currentPeriodEnd: state.currentPeriodEnd,
          cancelAt: state.cancelAt,
        },
      });
      await invalidateApiAccessCache();
    } catch (error) {
      console.error("[cancelSubscription] écriture en base après Stripe", error);
    }

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[cancelSubscription]", error);
    return { success: false, error: "Erreur lors de l'annulation" };
  }
}
