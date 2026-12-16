import { prisma } from "@/lib/prisma";
import { PLANS, getStripe } from "@/lib/stripe";
import type { PlanId } from "@/lib/stripe";
import { env } from "@/lib/env";
import { isMandataireSiret, isUserSuperAdmin, normalizeSiret } from "@/lib/proprietaire-access";
import { DEMO_PLAN_NAME, DEMO_SOCIETY_MAX_LOTS, isDemoSociety } from "@/lib/demo-society";
import { stripeSubscriptionState, subscriptionStateChanged } from "@/lib/stripe-subscription-state";
import {
  computeCoverageWithNewSubscription,
  computeOwnerCoverage,
  isImplicitTrialRunning,
  societiesLosingCoverage,
  loadOwnerScopeForSociety,
  loadOwnerScopeForUser,
  societyCountLabel,
  type OwnerCoverage,
  type OwnerScope,
} from "@/lib/subscription-coverage";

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
 * Formule effective d'une société : celle de l'abonnement de son propriétaire si elle
 * est couverte (`computeOwnerCoverage`, source unique), sinon sa propre fiche (essai :
 * formule de l'essai ; abonnement résilié ou impayé : Starter).
 */
export async function getEffectivePlan(societyId: string): Promise<PlanId> {
  const scope = await loadOwnerScopeForSociety(societyId);
  if (scope?.coverage.planId && scope.coverage.coveredIds.has(societyId)) return scope.coverage.planId;
  return getSocietyPlan(societyId);
}

/** Places de lots restantes d'une société selon son plan effectif. */
export type LotQuota =
  | { limited: false }
  | { limited: true; maxLots: number; planName: string; used: number; remaining: number };

/**
 * Plafond de lots de la société (plan effectif, couverture par le propriétaire comprise),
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

/** Résultat du contrôle de création de société (modèle « un abonnement par propriétaire »). */
export type SocietyLimitCheck = {
  allowed: boolean;
  message?: string;
  /**
   * La nouvelle société sera couverte tout de suite par l'abonnement du propriétaire
   * (aucun essai ouvert pour elle). false : première société, essai de 14 jours.
   */
  coveredBySubscription?: boolean;
  /** Nombre maximal de sociétés possédées après création (recompté sous verrou) ; absent = sans limite. */
  maxOwnedSocieties?: number;
};

/**
 * Création d'une société par `userId`, qui en devient le propriétaire (`ownerId`).
 * - Abonnement en cours : couverte tout de suite s'il reste une place dans le quota de
 *   la formule, sinon refus avec invitation à changer de formule.
 * - Sans abonnement payant : une seule société, à l'essai 14 jours.
 * - Sociétés exemptées (groupe mandataire) : gratuites, ne comptent pas, mais
 *   n'ouvrent aucune création illimitée (« Quota normal », 16/12/2026).
 * Les sociétés de démonstration ne comptent pas (audit A264).
 */
export async function checkSocietyLimit(userId: string): Promise<SocietyLimitCheck> {
  const scope = await loadOwnerScopeForUser(userId);

  // Sociétés exemptées (groupe mandataire) : gratuites et hors quota, mais elles ne
  // donnent aucun droit de création supplémentaire (décision « Quota normal » du
  // 16/12/2026). Le recomptage sous verrou porte sur toutes les sociétés possédées :
  // elles s'ajoutent donc au plafond transmis.
  const exempt = scope.exemptSocietyCount;
  const count = scope.societies.length;
  const { coverage } = scope;
  if (coverage.planId) {
    const planName = PLANS[coverage.planId].name;
    if (coverage.quota === -1) return { allowed: true, coveredBySubscription: true };
    if (count < coverage.quota) {
      return { allowed: true, coveredBySubscription: true, maxOwnedSocieties: coverage.quota + exempt };
    }
    return {
      allowed: false,
      message: `Votre formule ${planName} couvre ${societyCountLabel(coverage.quota)} et vous en avez déjà ${count}. Passez à la formule supérieure depuis Compte › Abonnement pour créer une nouvelle société.`,
    };
  }
  if (count === 0) return { allowed: true, coveredBySubscription: false, maxOwnedSocieties: 1 + exempt };
  return {
    allowed: false,
    message: "Sans abonnement payant, une seule société peut être créée, avec son essai gratuit de 14 jours. Souscrivez une formule depuis Compte › Abonnement pour créer d'autres sociétés.",
  };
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

export type SubscriptionActiveCheck = {
  active: boolean;
  message?: string;
  status?: string;
  trialEnd?: Date | null;
  daysLeft?: number;
};

function daysLeftUntil(date: Date | null | undefined): number | undefined {
  if (!date) return undefined;
  return Math.max(0, Math.ceil((date.getTime() - Date.now()) / (1000 * 60 * 60 * 24)));
}

/**
 * Accès en écriture d'une société (sinon : lecture seule, données conservées).
 *
 * Décidé par la couverture de l'abonnement du propriétaire (`computeOwnerCoverage`) :
 * - société couverte → active ;
 * - sinon, essai implicite de 14 jours en cours → active (statut TRIALING) ;
 * - sinon → inactive : essai terminé (TRIAL_EXPIRED), hors quota de la formule du
 *   propriétaire (OVER_LIMIT), paiement en échec (PAST_DUE — coupé dès le premier
 *   échec), abonnement résilié ou abandonné (CANCELED, UNPAID, INCOMPLETE), aucun
 *   abonnement (NONE).
 * Un abonnement Stripe lié dont le statut n'est pas ACTIVE est relu chez Stripe avant
 * de décider (webhook manqué).
 */
export async function checkSubscriptionActive(societyId: string): Promise<SubscriptionActiveCheck> {
  // Groupe mandataire (MTG Holding) : sort de la facturation du site.
  if (await isSocietyBillingExempt(societyId)) {
    return { active: true, status: "EXEMPT" };
  }
  // Société de démonstration : ni abonnement ni essai (audit A264).
  if (await isDemoSociety(societyId)) {
    return { active: true, status: "DEMO" };
  }

  let subscription = await prisma.subscription.findUnique({ where: { societyId } });
  if (subscription && subscription.status !== "ACTIVE" && subscription.stripeSubscriptionId) {
    subscription = await refreshFromStripe(subscription);
  }

  const scope = await loadOwnerScopeForSociety(societyId);
  // Périmètre illisible (société introuvable) : la société ne dépend que de sa propre fiche.
  const coverage = scope?.coverage
    ?? computeOwnerCoverage(subscription ? [{ id: societyId, name: "", createdAt: new Date(0), subscription }] : []);

  if (coverage.coveredIds.has(societyId)) {
    // Période d'essai Stripe de la société de facturation : jours restants affichés.
    if (subscription?.status === "TRIALING" && subscription.stripeSubscriptionId) {
      return { active: true, status: "TRIALING", trialEnd: subscription.trialEnd, daysLeft: daysLeftUntil(subscription.trialEnd) };
    }
    return { active: true, status: "ACTIVE" };
  }

  if (subscription && isImplicitTrialRunning(subscription)) {
    return { active: true, status: "TRIALING", trialEnd: subscription.trialEnd, daysLeft: daysLeftUntil(subscription.trialEnd) };
  }

  // Essai implicite terminé : clos en base (statut CANCELED, données conservées).
  if (subscription && subscription.status === "TRIALING" && !subscription.stripeSubscriptionId) {
    await prisma.subscription.updateMany({
      where: { id: subscription.id, status: "TRIALING", stripeSubscriptionId: null },
      data: { status: "CANCELED" },
    });
    if (coverage.planId) return overLimitResult(coverage, scope);
    return {
      active: false,
      status: "TRIAL_EXPIRED",
      trialEnd: subscription.trialEnd,
      message: "Votre période d'essai est terminée. Souscrivez un abonnement pour continuer : vos données sont conservées en lecture seule.",
    };
  }

  // Le propriétaire a un abonnement en cours, mais cette société est hors quota.
  if (coverage.planId) return overLimitResult(coverage, scope);

  if (!subscription) {
    return {
      active: false,
      status: "NONE",
      message: "Aucun abonnement trouvé. Veuillez souscrire un plan.",
    };
  }

  // Paiement en échec sur l'abonnement du propriétaire (porté par une autre de ses
  // sociétés) : même statut et même message pour toutes ses sociétés.
  const ownerPastDue = scope?.societies.some((s) => s.subscription?.status === "PAST_DUE") ?? false;
  const status = subscription.status === "PAST_DUE" || ownerPastDue ? "PAST_DUE" : subscription.status;
  return {
    active: false,
    status,
    message: status === "PAST_DUE"
      ? "Votre paiement a échoué : vos sociétés sont en lecture seule. Mettez à jour votre moyen de paiement depuis Compte › Abonnement."
      : "Votre abonnement n'est plus actif : vos données sont conservées en lecture seule. Souscrivez un plan pour continuer.",
  };
}

function overLimitResult(coverage: OwnerCoverage, scope: OwnerScope | null): SubscriptionActiveCheck {
  const planName = coverage.planId ? PLANS[coverage.planId].name : "";
  const billing = scope?.societies.find((s) => s.id === coverage.billingSocietyId);
  return {
    active: false,
    status: "OVER_LIMIT",
    message: `Votre formule ${planName} couvre ${societyCountLabel(coverage.quota)}${billing ? ` (abonnement porté par « ${billing.name} »)` : ""} : cette société n'est pas couverte et reste en lecture seule. Passez à la formule supérieure pour la réactiver.`,
  };
}

type SubscriptionRow = NonNullable<Awaited<ReturnType<typeof prisma.subscription.findUnique>>>;

/**
 * Relit chez Stripe un abonnement lié non ACTIVE et enregistre l'état relu (statut,
 * formule, prix, dates — `stripeSubscriptionState`). Écriture conditionnelle : si un
 * webhook a remplacé l'abonnement courant entre-temps, rien n'est recopié. En cas
 * d'erreur Stripe, la ligne de la base est rendue telle quelle.
 */
async function refreshFromStripe(subscription: SubscriptionRow): Promise<SubscriptionRow> {
  try {
    const stripeSub = await getStripe().subscriptions.retrieve(subscription.stripeSubscriptionId!);
    const state = stripeSubscriptionState(stripeSub, subscription.planId);
    if (!subscriptionStateChanged(subscription, state)) return subscription;
    const data = {
      status: state.status,
      planId: state.planId,
      ...(state.stripePriceId ? { stripePriceId: state.stripePriceId } : {}),
      currentPeriodEnd: state.currentPeriodEnd,
      trialEnd: state.trialEnd ?? subscription.trialEnd,
      cancelAt: state.cancelAt,
      ...(state.trialEnd ? { trialUsed: true } : {}),
    };
    const result = await prisma.subscription.updateMany({
      where: { id: subscription.id, stripeSubscriptionId: subscription.stripeSubscriptionId },
      data,
    });
    return (result?.count ?? 0) > 0 ? { ...subscription, ...data } : subscription;
  } catch {
    // En cas d'erreur Stripe, continuer avec les données locales
    return subscription;
  }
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
  // Formule effective : une société couverte par l'abonnement Enterprise de son
  // propriétaire y a droit (modèle « un abonnement par propriétaire »).
  const plan = await getEffectivePlan(societyId);
  if (plan !== "ENTERPRISE") {
    return {
      allowed: false,
      message: "La signature électronique est réservée à la formule Enterprise. Mettez à jour votre abonnement.",
    };
  }
  return { allowed: true };
}

/**
 * Accès à l'API publique v1 (offre Enterprise, décision A247 du 17/12/2026).
 *
 * Autorisé si la société est exemptée (groupe mandataire), ou si son abonnement
 * est actif (couverture par l'abonnement du propriétaire, `checkSubscriptionActive`) ET que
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

/** Formule inscrite sur la fiche de la société (Starter si absente, résiliée ou impayée). */
async function getSocietyPlan(societyId: string): Promise<PlanId> {
  const subscription = await prisma.subscription.findUnique({
    where: { societyId },
    select: { planId: true, status: true },
  });
  if (!subscription) return "STARTER";
  if (subscription.status === "CANCELED" || subscription.status === "UNPAID") return "STARTER";
  return (subscription.planId in PLANS ? subscription.planId : "STARTER") as PlanId;
}

/**
 * Niveau d'usage d'une société pour les quotas de consommation (IA, courriels) :
 * groupe exempté, plan effectif, et essai en cours (statut TRIALING ou absent,
 * société non couverte par l'abonnement de son propriétaire).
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
  const scope = await loadOwnerScopeForSociety(societyId);
  const covered = Boolean(scope?.coverage.planId && scope.coverage.coveredIds.has(societyId));
  const planId = covered ? scope!.coverage.planId! : await getSocietyPlan(societyId);
  const trial = !covered && (!subscription || subscription.status === "TRIALING");
  return { exempt: false, planId, trial };
}

// ─── Changement de formule et résiliation : conséquences calculées d'avance ────

/**
 * Conséquences d'un changement de formule (`targetPlanId`) ou d'une résiliation
 * (`targetPlanId` null) de l'abonnement porté par `societyId`, sans rien modifier.
 *
 * - `readOnlySocieties` : sociétés du propriétaire couvertes aujourd'hui et plus après
 *   (elles passeraient en lecture seule, données conservées).
 * - Rétrogradation (règle 6) : `blocked` tant que le propriétaire dépasse le quota de la
 *   formule visée — sociétés, lots ou utilisateurs d'une société couverte ; `messages`
 *   dit lesquels. Une résiliation n'est jamais bloquée (l'écran liste les sociétés).
 * Les sociétés dont `viewerUserId` n'est pas membre sont comptées, jamais nommées.
 */
export interface PlanChangeImpact {
  blocked: boolean;
  messages: string[];
  /** Noms des sociétés (dont l'utilisateur est membre) qui passeraient en lecture seule. */
  readOnlySocieties: string[];
  /** Autres sociétés du propriétaire, dont l'utilisateur n'est pas membre, qui passeraient en lecture seule. */
  otherReadOnlyCount: number;
}

export async function computePlanChangeImpact(
  societyId: string,
  targetPlanId: PlanId | null,
  viewerUserId: string
): Promise<PlanChangeImpact> {
  const scope = await loadOwnerScopeForSociety(societyId);
  if (!scope) return { blocked: false, messages: [], readOnlySocieties: [], otherReadOnlyCount: 0 };

  const after = computeOwnerCoverage(scope.societies, { societyId, planId: targetPlanId });
  const losing = societiesLosingCoverage(scope.coverage, after);

  const memberships = (await prisma.userSociety.findMany({
    where: { userId: viewerUserId, societyId: { in: scope.societies.map((s) => s.id) } },
    select: { societyId: true },
  })) ?? [];
  const visible = new Set(memberships.map((m) => m.societyId));
  const label = (s: { societyId: string; name: string }) => (visible.has(s.societyId) ? `« ${s.name} »` : null);

  const readOnlySocieties = losing.filter((s) => visible.has(s.societyId)).map((s) => s.name);
  const otherReadOnlyCount = losing.length - readOnlySocieties.length;

  if (targetPlanId === null) {
    return { blocked: false, messages: [], readOnlySocieties, otherReadOnlyCount };
  }

  const messages: string[] = [];
  const targetName = PLANS[targetPlanId].name;
  if (losing.length > 0) {
    const named = losing.map(label).filter((n): n is string => n !== null);
    const others = losing.length - named.length;
    const list = [
      ...named,
      ...(others > 0 ? [`${others} autre${others > 1 ? "s" : ""} société${others > 1 ? "s" : ""} dont vous n'êtes pas membre`] : []),
    ].join(", ");
    messages.push(
      `La formule ${targetName} couvre ${societyCountLabel(after.quota)} ; votre compte en compte ${scope.societies.length}. Ne seraient plus couvertes : ${list}.`
    );
  }

  // Lots et utilisateurs de chaque société qui resterait couverte, selon la formule appliquée après le changement.
  const limits = PLANS[after.planId ?? targetPlanId];
  for (const line of after.societies.filter((s) => s.covered)) {
    const name = label(line) ?? "une société dont vous n'êtes pas membre";
    if (limits.maxLots !== -1) {
      const lots = await prisma.lot.count({ where: { building: { societyId: line.societyId } } });
      if (lots > limits.maxLots) messages.push(`${name} : ${lots} lots (limite de la formule ${limits.name} : ${limits.maxLots}).`);
    }
    if (limits.maxUsers !== -1) {
      const users = await prisma.userSociety.count({ where: { societyId: line.societyId } });
      if (users > limits.maxUsers) messages.push(`${name} : ${users} utilisateurs (limite de la formule ${limits.name} : ${limits.maxUsers}).`);
    }
  }

  return { blocked: messages.length > 0, messages, readOnlySocieties, otherReadOnlyCount };
}

/**
 * Nouvelle souscription de `planId` sur `societyId` (sans contrat en cours) : sociétés
 * du propriétaire qui resteront en lecture seule parce que la formule ne les couvre pas.
 * Décision du 16/12/2026 « Autoriser » : une formule trop petite reste souscriptible,
 * l'écran prévient avant le paiement. `blocked` ne vient que de l'usage de la société.
 */
export async function computeNewSubscriptionImpact(
  societyId: string,
  planId: PlanId,
  viewerUserId: string
): Promise<PlanChangeImpact> {
  const fit = await checkUsageFitsPlan(societyId, planId);
  const scope = await loadOwnerScopeForSociety(societyId);
  if (!scope) return { blocked: !fit.allowed, messages: fit.message ? [fit.message] : [], readOnlySocieties: [], otherReadOnlyCount: 0 };
  const after = computeCoverageWithNewSubscription(scope.societies, societyId, planId);
  const uncovered = after.societies.filter((s) => !s.covered);
  const memberships = (await prisma.userSociety.findMany({
    where: { userId: viewerUserId, societyId: { in: uncovered.map((s) => s.societyId) } },
    select: { societyId: true },
  })) ?? [];
  const visible = new Set(memberships.map((m) => m.societyId));
  const readOnlySocieties = uncovered.filter((s) => visible.has(s.societyId)).map((s) => s.name);
  return {
    blocked: !fit.allowed,
    messages: fit.message ? [fit.message] : [],
    readOnlySocieties,
    otherReadOnlyCount: uncovered.length - readOnlySocieties.length,
  };
}

/** Lots et utilisateurs de la société dans les limites d'une formule (nouvelle souscription). */
export async function checkUsageFitsPlan(societyId: string, planId: PlanId): Promise<{ allowed: boolean; message?: string }> {
  const limits = PLANS[planId];
  const reasons: string[] = [];
  if (limits.maxLots !== -1) {
    const lots = await prisma.lot.count({ where: { building: { societyId } } });
    if (lots > limits.maxLots) reasons.push(`${lots} lots (limite : ${limits.maxLots})`);
  }
  if (limits.maxUsers !== -1) {
    const users = await prisma.userSociety.count({ where: { societyId } });
    if (users > limits.maxUsers) reasons.push(`${users} utilisateurs (limite : ${limits.maxUsers})`);
  }
  if (reasons.length === 0) return { allowed: true };
  return {
    allowed: false,
    message: `La formule ${limits.name} ne suffit pas pour cette société : ${reasons.join(", ")}. Choisissez une formule supérieure ou réduisez votre utilisation.`,
  };
}
