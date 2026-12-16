import { prisma } from "@/lib/prisma";
import { PLANS, getStripe, planIdFromPriceId } from "@/lib/stripe";
import type { PlanId } from "@/lib/stripe";
import { env } from "@/lib/env";
import { isMandataireSiret, isUserSuperAdmin, normalizeSiret } from "@/lib/proprietaire-access";
import { DEMO_PLAN_NAME, DEMO_SOCIETY_MAX_LOTS, isDemoSociety } from "@/lib/demo-society";

/**
 * Une société appartient-elle au groupe mandataire (MTG Holding), auquel cas
 * elle est exemptée de la facturation du site. L'identification se fait via le
 * SIRET de son Proprietaire, comparé à `env.PA_MANDATAIRE_SIRET`.
 *
 * Sécurité : n'importe quel utilisateur peut créer un Proprietaire et saisir
 * un SIRET quelconque. L'exemption exige donc EN PLUS que l'utilisateur qui
 * possède ce Proprietaire (Proprietaire.userId) soit SUPER_ADMIN d'au moins
 * une société — en production, seul le dirigeant réel du groupe l'est.
 *
 * Non configuré (env absente) → aucune société n'est exemptée.
 */
export async function isSocietyBillingExempt(societyId: string): Promise<boolean> {
  if (!normalizeSiret(env.PA_MANDATAIRE_SIRET)) return false;

  try {
    const soc = await prisma.society.findUnique({
      where: { id: societyId },
      select: { proprietaire: { select: { siret: true, userId: true } } },
    });
    if (!isMandataireSiret(soc?.proprietaire?.siret)) return false;
    return await isUserSuperAdmin(soc?.proprietaire?.userId);
  } catch {
    return false;
  }
}

/**
 * Retourne tous les societyId qui partagent le même Proprietaire que la
 * société passée en argument (y compris elle-même). Si la société n'a pas
 * de Proprietaire renseigné, retourne juste `[societyId]`.
 *
 * Résilient : si la lookup échoue (test non mocké, DB indisponible…), on
 * retombe sur `[societyId]` plutôt que de bloquer l'évaluation d'un plan.
 */
async function getGroupSocietyIds(societyId: string): Promise<string[]> {
  try {
    const soc = await prisma.society.findUnique({
      where: { id: societyId },
      select: { proprietaireId: true },
    });
    if (!soc?.proprietaireId) return [societyId];
    const siblings = await prisma.society.findMany({
      where: { proprietaireId: soc.proprietaireId },
      select: { id: true },
    });
    const ids = siblings?.map((s) => s.id) ?? [];
    return ids.length > 0 ? ids : [societyId];
  } catch {
    return [societyId];
  }
}

/**
 * Retourne le plan effectif d'une société en tenant compte de la couverture
 * par un abonnement propriétaire (multi-société).
 */
async function getEffectivePlan(societyId: string): Promise<PlanId> {
  const ownPlan = await getSocietyPlan(societyId);
  const ownLimits = PLANS[ownPlan];
  // Si le plan propre est illimité, pas besoin d'aller plus loin
  if (ownLimits.maxLots === -1 && ownLimits.maxUsers === -1) return ownPlan;

  const coverage = await checkCoveredByOwnerSubscription(societyId);
  if (!coverage.covered || coverage.overLimit) return ownPlan;

  // Trouver le meilleur plan actif parmi toutes les sociétés des admins ET
  // du même groupe (Proprietaire) — un abonnement souscrit par une société
  // du groupe couvre les autres sociétés du groupe.
  const admins = await prisma.userSociety.findMany({
    where: { societyId, role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] } },
    select: { userId: true },
  });
  const adminUserIds = admins.map((a) => a.userId);
  const allMemberships = adminUserIds.length > 0
    ? await prisma.userSociety.findMany({
        where: { userId: { in: adminUserIds }, role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] } },
        select: { societyId: true },
      })
    : [];
  const groupSocietyIds = await getGroupSocietyIds(societyId);
  const allSocietyIds = [
    ...new Set([
      ...allMemberships.map((m) => m.societyId),
      ...groupSocietyIds,
    ]),
  ];
  const activeSubs = await prisma.subscription.findMany({
    where: { societyId: { in: allSocietyIds }, status: "ACTIVE" },
    select: { planId: true },
  });
  const planRank: Record<string, number> = { ENTERPRISE: 3, PRO: 2, STARTER: 1 };
  const bestPlanId = activeSubs.sort((a, b) => (planRank[b.planId] ?? 0) - (planRank[a.planId] ?? 0))[0]?.planId as PlanId | undefined;
  return bestPlanId ?? ownPlan;
}

/** Places de lots restantes d'une société selon son plan effectif. */
export type LotQuota =
  | { limited: false }
  | { limited: true; maxLots: number; planName: string; used: number; remaining: number };

/**
 * Plafond de lots de la société (plan effectif, couverture de groupe comprise),
 * lots existants et places restantes. Société exemptée ou plan illimité :
 * `{ limited: false }`.
 */
export async function getLotQuota(societyId: string): Promise<LotQuota> {
  // Société de démonstration : plafond propre, hors offre (audit A264).
  if (await isDemoSociety(societyId)) {
    const used = await prisma.lot.count({ where: { building: { societyId } } });
    return {
      limited: true,
      maxLots: DEMO_SOCIETY_MAX_LOTS,
      planName: DEMO_PLAN_NAME,
      used,
      remaining: Math.max(0, DEMO_SOCIETY_MAX_LOTS - used),
    };
  }
  if (await isSocietyBillingExempt(societyId)) return { limited: false };
  const plan = await getEffectivePlan(societyId);
  const limits = PLANS[plan];
  if (limits.maxLots === -1) return { limited: false };

  const used = await prisma.lot.count({ where: { building: { societyId } } });
  return {
    limited: true,
    maxLots: limits.maxLots,
    planName: limits.name,
    used,
    remaining: Math.max(0, limits.maxLots - used),
  };
}

/**
 * Verifie si une societe a atteint la limite de lots de son plan.
 * Retourne { allowed: true } ou { allowed: false, message: string }.
 */
export async function checkLotLimit(societyId: string): Promise<{ allowed: boolean; message?: string }> {
  const quota = await getLotQuota(societyId);
  if (!quota.limited) return { allowed: true };
  if (quota.remaining <= 0) {
    return {
      allowed: false,
      message: `Limite de ${quota.maxLots} lots atteinte pour le plan ${quota.planName}. Passez au plan supérieur.`,
    };
  }
  return { allowed: true };
}

/**
 * Verifie si un utilisateur a atteint la limite de societes de son plan.
 */
export async function checkSocietyLimit(userId: string): Promise<{ allowed: boolean; message?: string }> {
  // La société de démonstration ne compte pas dans le quota (audit A264).
  const userSocieties = await prisma.userSociety.findMany({
    where: { userId, society: { isDemo: false } },
    select: { societyId: true },
  });

  if (userSocieties.length === 0) return { allowed: true };

  let maxAllowed = 1;
  for (const us of userSocieties) {
    const plan = await getSocietyPlan(us.societyId);
    const limits = PLANS[plan];
    if (limits.maxSocieties === -1) return { allowed: true };
    if (limits.maxSocieties > maxAllowed) maxAllowed = limits.maxSocieties;
  }

  if (userSocieties.length >= maxAllowed) {
    return {
      allowed: false,
      message: `Limite de ${maxAllowed} sociétés atteinte. Passez au plan supérieur.`,
    };
  }
  return { allowed: true };
}

/**
 * Verifie si une societe a atteint la limite d'utilisateurs de son plan.
 */
/** Plafond d'utilisateurs du plan effectif d'une société (`limited: false` si exemptée ou illimité). */
export type UserSeatLimit = { limited: false } | { limited: true; maxUsers: number; message: string };

export async function getUserSeatLimit(societyId: string): Promise<UserSeatLimit> {
  // Société de démonstration : son seul membre est l'utilisateur qui l'a créée
  // (aucune invitation, donc aucun courriel vers un tiers) — plafond 0 nouveau membre.
  if (await isDemoSociety(societyId)) {
    return { limited: true, maxUsers: 0, message: "La société de démonstration n'accueille pas d'autres utilisateurs." };
  }
  if (await isSocietyBillingExempt(societyId)) return { limited: false };
  const plan = await getEffectivePlan(societyId);
  const limits = PLANS[plan];
  if (limits.maxUsers === -1) return { limited: false };
  return {
    limited: true,
    maxUsers: limits.maxUsers,
    message: `Limite de ${limits.maxUsers} utilisateurs atteinte pour le plan ${limits.name}. Passez au plan supérieur.`,
  };
}

/** Vérifie si une société peut accueillir un nouveau membre. */
export async function checkUserLimit(societyId: string): Promise<{ allowed: boolean; message?: string }> {
  const limit = await getUserSeatLimit(societyId);
  if (!limit.limited) return { allowed: true };
  // Aucune place (société de démonstration) : refus sans compter.
  if (limit.maxUsers <= 0) return { allowed: false, message: limit.message };

  const count = await prisma.userSociety.count({ where: { societyId } });
  if (count >= limit.maxUsers) return { allowed: false, message: limit.message };
  return { allowed: true };
}

/**
 * Verifie si l'abonnement d'une societe est actif (non expire, non annule).
 * Gère aussi l'expiration de l'essai implicite (trialEnd dépassé).
 * Si un abonnement Stripe existe et que le statut DB n'est pas ACTIVE,
 * effectue une synchronisation Stripe silencieuse avant de décider.
 */
export async function checkSubscriptionActive(societyId: string): Promise<{
  active: boolean;
  message?: string;
  status?: string;
  trialEnd?: Date | null;
  daysLeft?: number;
}> {
  // Groupe mandataire (MTG Holding) : sort de la facturation du site.
  if (await isSocietyBillingExempt(societyId)) {
    return { active: true, status: "EXEMPT" };
  }
  // Société de démonstration : ni abonnement ni essai (audit A264).
  if (await isDemoSociety(societyId)) {
    return { active: true, status: "DEMO" };
  }

  let subscription = await prisma.subscription.findUnique({
    where: { societyId },
  });

  // Pas d'abonnement du tout = pas de société valide
  if (!subscription) {
    return {
      active: false,
      status: "NONE",
      message: "Aucun abonnement trouvé. Veuillez souscrire un plan.",
    };
  }

  // Si le statut n'est pas ACTIVE et qu'un abonnement Stripe existe,
  // tenter une synchronisation silencieuse depuis Stripe
  if (subscription.status !== "ACTIVE" && subscription.stripeSubscriptionId) {
    try {
      const stripeSub = await getStripe().subscriptions.retrieve(subscription.stripeSubscriptionId);
      const statusMap: Record<string, string> = {
        trialing: "TRIALING", active: "ACTIVE", past_due: "PAST_DUE",
        canceled: "CANCELED", unpaid: "UNPAID", incomplete: "INCOMPLETE",
        incomplete_expired: "CANCELED", paused: "CANCELED",
      };
      const newStatus = statusMap[stripeSub.status] ?? "INCOMPLETE";
      const priceId = stripeSub.items.data[0]?.price?.id ?? null;
      const resolvedPlanId = (priceId ? planIdFromPriceId(priceId) : null)
        ?? (stripeSub.metadata?.planId as PlanId | undefined)
        ?? subscription.planId;
      const item = stripeSub.items?.data?.[0];
      const rawItem = item as unknown as Record<string, unknown>;
      const periodEnd = typeof rawItem?.current_period_end === "number"
        ? new Date(rawItem.current_period_end * 1000) : null;

      subscription = await prisma.subscription.update({
        where: { id: subscription.id },
        data: {
          status: newStatus as "TRIALING" | "ACTIVE" | "PAST_DUE" | "CANCELED" | "UNPAID" | "INCOMPLETE",
          planId: resolvedPlanId as "STARTER" | "PRO" | "ENTERPRISE",
          stripePriceId: priceId,
          currentPeriodEnd: periodEnd,
          trialEnd: stripeSub.trial_end ? new Date(stripeSub.trial_end * 1000) : subscription.trialEnd,
          cancelAt: stripeSub.cancel_at ? new Date(stripeSub.cancel_at * 1000) : null,
          ...(stripeSub.trial_end ? { trialUsed: true } : {}),
        },
      });
    } catch {
      // En cas d'erreur Stripe, continuer avec les données locales
    }
  }

  // Statuts actifs
  if (subscription.status === "ACTIVE") {
    return { active: true, status: "ACTIVE" };
  }

  // Essai en cours : vérifier si la date d'expiration est dépassée
  if (subscription.status === "TRIALING") {
    if (subscription.trialEnd && new Date() > subscription.trialEnd) {
      // Essai expiré : la couverture par l'abonnement d'une autre société du
      // groupe ou de l'administrateur se vérifie AVANT de conclure (A87). Le
      // statut de l'essai ne bascule en CANCELED que sans couverture.
      const expiredTrialCoverage = await checkCoveredByOwnerSubscription(societyId);
      if (expiredTrialCoverage.covered) {
        return { active: true, status: "ACTIVE" };
      }
      await prisma.subscription.update({
        where: { id: subscription.id },
        data: { status: "CANCELED" },
      });
      if (expiredTrialCoverage.overLimit) {
        return overLimitResult(expiredTrialCoverage);
      }
      return {
        active: false,
        status: "TRIAL_EXPIRED",
        trialEnd: subscription.trialEnd,
        message: "Votre période d'essai est terminée. Souscrivez un abonnement pour continuer.",
      };
    }
    // Trial encore actif — vérifier si couvert par un abonnement ACTIVE d'une autre société
    const trialOwnerCoverage = await checkCoveredByOwnerSubscription(societyId);
    if (trialOwnerCoverage.covered) {
      return { active: true, status: "ACTIVE" };
    }
    // Non couvert : afficher le warning d'essai
    const daysLeft = subscription.trialEnd
      ? Math.max(0, Math.ceil((subscription.trialEnd.getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
      : null;
    return {
      active: true,
      status: "TRIALING",
      trialEnd: subscription.trialEnd,
      daysLeft: daysLeft ?? undefined,
    };
  }

  // Tous les autres statuts (CANCELED, PAST_DUE, UNPAID, INCOMPLETE)
  // Vérifier si l'utilisateur admin a un abonnement ACTIVE sur une autre société
  // et si ce plan couvre suffisamment de sociétés pour inclure celle-ci.
  const ownerCoverage = await checkCoveredByOwnerSubscription(societyId);
  if (ownerCoverage.covered) {
    return { active: true, status: "ACTIVE" };
  }
  if (ownerCoverage.overLimit) {
    return overLimitResult(ownerCoverage);
  }

  return {
    active: false,
    status: subscription.status,
    message: subscription.status === "PAST_DUE"
      ? "Votre paiement a échoué. Veuillez mettre à jour votre moyen de paiement."
      : "Votre abonnement n'est plus actif. Souscrivez un plan pour continuer.",
  };
}

function overLimitResult(coverage: { planName?: string; maxSocieties?: number }) {
  return {
    active: false,
    status: "OVER_LIMIT",
    message: `Votre plan ${coverage.planName ?? ""} est limité à ${coverage.maxSocieties} société${coverage.maxSocieties && coverage.maxSocieties > 1 ? "s" : ""}. Passez au plan supérieur pour activer cette société.`,
  };
}

/**
 * Vérifie si une société est couverte par l'abonnement ACTIVE de l'utilisateur admin,
 * en tenant compte de la limite de sociétés autorisées par le plan.
 *
 * Les sociétés sont priorisées par date de création (la plus ancienne = priorité 1).
 * La société sur laquelle l'abonnement est souscrit est toujours prioritaire (slot 0).
 *
 * Retourne :
 *   - covered: true  → société dans le quota du plan
 *   - overLimit: true → l'utilisateur a un plan actif mais cette société dépasse le quota
 *   - (les deux false) → pas de plan actif trouvé
 */
export async function checkCoveredByOwnerSubscription(societyId: string): Promise<{
  covered: boolean;
  overLimit: boolean;
  planName?: string;
  maxSocieties?: number;
}> {
  // 1. Trouver les admins de cette société
  const admins = await prisma.userSociety.findMany({
    where: {
      societyId,
      role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] },
    },
    select: { userId: true },
  });

  const adminUserIds = admins.map((a) => a.userId);

  // 2a. Toutes les sociétés gérées par ces admins (y compris la courante)
  const allMemberships = adminUserIds.length > 0
    ? await prisma.userSociety.findMany({
        where: {
          userId: { in: adminUserIds },
          role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] },
        },
        select: { societyId: true },
      })
    : [];

  // 2b. Toutes les sociétés du MÊME groupe (Proprietaire) — un abonnement
  // souscrit sur une société du groupe doit couvrir les autres sociétés
  // du même groupe même si elles sont gérées par un admin différent.
  const groupSocietyIds = await getGroupSocietyIds(societyId);

  const allSocietyIds = [
    ...new Set([
      ...allMemberships.map((m) => m.societyId),
      ...groupSocietyIds,
    ]),
  ];
  if (allSocietyIds.length === 0) return { covered: false, overLimit: false };

  // 3. Chercher le meilleur abonnement ACTIVE parmi toutes ces sociétés
  const activeSubscriptions = (await prisma.subscription.findMany({
    where: {
      societyId: { in: allSocietyIds },
      status: "ACTIVE",
    },
    select: { societyId: true, planId: true },
  })) ?? [];
  if (activeSubscriptions.length === 0) return { covered: false, overLimit: false };

  // Prendre le plan le plus généreux (ENTERPRISE > PRO > STARTER)
  const planRank: Record<string, number> = { ENTERPRISE: 3, PRO: 2, STARTER: 1 };
  const bestSub = activeSubscriptions.sort(
    (a, b) => (planRank[b.planId] ?? 0) - (planRank[a.planId] ?? 0)
  )[0];

  const planId = bestSub.planId as PlanId;
  const limits = PLANS[planId];
  const maxSocieties = limits?.maxSocieties ?? 1;

  // Plan illimité → toujours couvert
  if (maxSocieties === -1) return { covered: true, overLimit: false };

  // 4. Ordonner les sociétés par date de création (la plus ancienne en premier)
  //    La société sur laquelle l'abonnement est souscrit est toujours en tête.
  // Une société de démonstration n'occupe aucune place du plan (audit A264).
  const societies = await prisma.society.findMany({
    where: { id: { in: allSocietyIds }, isDemo: false },
    select: { id: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  // La société "payante" remonte en premier
  const payingSocietyId = bestSub.societyId;
  const sorted = [
    ...societies.filter((s) => s.id === payingSocietyId),
    ...societies.filter((s) => s.id !== payingSocietyId),
  ];

  const coveredIds = new Set(sorted.slice(0, maxSocieties).map((s) => s.id));

  if (coveredIds.has(societyId)) {
    return { covered: true, overLimit: false };
  }

  // Cette société existe mais dépasse le quota du plan
  return {
    covered: false,
    overLimit: true,
    planName: limits?.name,
    maxSocieties,
  };
}

/**
 * Verifie si un utilisateur doit obligatoirement avoir le 2FA active.
 * C'est le cas si l'une de ses societes a un plan ENTERPRISE actif.
 */
export async function requiresTwoFactor(userId: string): Promise<boolean> {
  // Lecture ciblée (appelée par le gabarit de chaque page tant que le 2FA n'est pas
  // activé) : seuls le rôle et l'abonnement servent, pas la fiche société entière.
  const memberships = await prisma.userSociety.findMany({
    where: { userId },
    select: {
      role: true,
      society: {
        select: {
          subscription: { select: { planId: true, status: true } },
        },
      },
    },
  });

  // L'obligation 2FA Enterprise ne s'applique qu'aux rôles d'administration
  // (ADMIN_SOCIETE / SUPER_ADMIN). Les COMPTABLE, GESTIONNAIRE et LECTURE
  // ne sont pas forcés à activer le 2FA, même si une de leurs sociétés
  // est sous plan Enterprise.
  return memberships.some(
    (m) =>
      ["ADMIN_SOCIETE", "SUPER_ADMIN"].includes(m.role) &&
      m.society.subscription?.planId === "ENTERPRISE" &&
      ["ACTIVE", "TRIALING"].includes(m.society.subscription?.status ?? "")
  );
}

/**
 * Verifie si une societe a acces a la signature electronique (plan ENTERPRISE uniquement).
 */
export async function checkSignatureFeature(societyId: string): Promise<{ allowed: boolean; message?: string }> {
  const plan = await getSocietyPlan(societyId);
  if (plan !== "ENTERPRISE") {
    return {
      allowed: false,
      message: "La signature electronique est reservee au plan Enterprise. Mettez a jour votre abonnement.",
    };
  }
  return { allowed: true };
}

/**
 * Accès à l'API publique v1 (offre Enterprise, décision A247 du 17/12/2026).
 *
 * Autorisé si la société est exemptée (groupe mandataire), ou si son abonnement
 * est actif (couverture de groupe comprise, `checkSubscriptionActive`) ET que
 * son plan effectif est ENTERPRISE. Vérifié à CHAQUE requête de l'API : un
 * abonnement expiré ou rétrogradé coupe l'accès immédiatement, sans révoquer
 * les clés.
 */
export type ApiAccessCheck =
  | { allowed: true }
  | { allowed: false; code: "PLAN_REQUIRED" | "SUBSCRIPTION_INACTIVE"; message: string };

export async function checkApiAccess(societyId: string): Promise<ApiAccessCheck> {
  if (await isSocietyBillingExempt(societyId)) return { allowed: true };

  const subscription = await checkSubscriptionActive(societyId);
  if (!subscription.active) {
    return {
      allowed: false,
      code: "SUBSCRIPTION_INACTIVE",
      message: `L'abonnement de la société n'est plus actif : l'accès à l'API est suspendu.${subscription.message ? ` ${subscription.message}` : ""}`,
    };
  }

  const plan = await getEffectivePlan(societyId);
  if (plan !== "ENTERPRISE") {
    return {
      allowed: false,
      code: "PLAN_REQUIRED",
      message: "L'API publique est réservée à l'offre Enterprise. Changez d'offre depuis Compte › Abonnement pour l'activer.",
    };
  }
  return { allowed: true };
}

/** Retrouve le planId d'une societe (STARTER par defaut).
 *  Si le statut n'est pas ACTIVE et qu'un abonnement Stripe existe,
 *  synchronise silencieusement depuis Stripe pour avoir le bon plan. */
async function getSocietyPlan(societyId: string): Promise<PlanId> {
  const subscription = await prisma.subscription.findUnique({
    where: { societyId },
    select: { planId: true, status: true, stripeSubscriptionId: true, id: true, stripePriceId: true },
  });

  if (!subscription) return "STARTER";

  // Sync silencieuse si statut pas ACTIVE et Stripe configuré
  if (subscription.status !== "ACTIVE" && subscription.stripeSubscriptionId) {
    try {
      const stripeSub = await getStripe().subscriptions.retrieve(subscription.stripeSubscriptionId);
      const statusMap: Record<string, string> = {
        trialing: "TRIALING", active: "ACTIVE", past_due: "PAST_DUE",
        canceled: "CANCELED", unpaid: "UNPAID", incomplete: "INCOMPLETE",
        incomplete_expired: "CANCELED", paused: "CANCELED",
      };
      const newStatus = statusMap[stripeSub.status] ?? "INCOMPLETE";
      const priceId = stripeSub.items.data[0]?.price?.id ?? null;
      const resolvedPlanId = (priceId ? planIdFromPriceId(priceId) : null)
        ?? (stripeSub.metadata?.planId as PlanId | undefined)
        ?? subscription.planId;
      await prisma.subscription.update({
        where: { id: subscription.id },
        data: {
          status: newStatus as "TRIALING" | "ACTIVE" | "PAST_DUE" | "CANCELED" | "UNPAID" | "INCOMPLETE",
          planId: resolvedPlanId as "STARTER" | "PRO" | "ENTERPRISE",
          stripePriceId: priceId,
          ...(stripeSub.trial_end ? { trialUsed: true } : {}),
        },
      });
      if (newStatus === "CANCELED" || newStatus === "UNPAID") return "STARTER";
      return resolvedPlanId as PlanId;
    } catch {
      // En cas d'erreur Stripe, utiliser les données locales
    }
  }

  if (subscription.status === "CANCELED" || subscription.status === "UNPAID") return "STARTER";
  return subscription.planId as PlanId;
}

/**
 * Niveau d'usage d'une société pour les quotas de consommation (IA, courriels) :
 * groupe exempté, plan effectif, et essai en cours (statut TRIALING ou absent,
 * non couvert par l'abonnement actif d'une autre société du même titulaire).
 */
export type SocietyUsageTier = { exempt: boolean; planId: PlanId; trial: boolean };

export async function getSocietyUsageTier(societyId: string): Promise<SocietyUsageTier> {
  // Démonstration : quotas d'un essai (jamais ceux d'une société exemptée).
  if (await isDemoSociety(societyId)) return { exempt: false, planId: "STARTER", trial: true };
  if (await isSocietyBillingExempt(societyId)) return { exempt: true, planId: "ENTERPRISE", trial: false };
  const subscription = await prisma.subscription.findUnique({
    where: { societyId },
    select: { status: true },
  });
  const planId = await getEffectivePlan(societyId);
  let trial = !subscription || subscription.status === "TRIALING";
  if (trial) {
    const coverage = await checkCoveredByOwnerSubscription(societyId);
    if (coverage.covered) trial = false;
  }
  return { exempt: false, planId, trial };
}
