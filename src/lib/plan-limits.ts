import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { PLANS, getStripe } from "@/lib/stripe";
import type { PlanId } from "@/lib/stripe";
import { env } from "@/lib/env";
import { isMandataireSiret, isUserSuperAdmin, normalizeSiret } from "@/lib/proprietaire-access";
import { DEMO_PLAN_NAME, DEMO_SOCIETY_MAX_LOTS, isDemoSociety } from "@/lib/demo-society";
import { stripeSubscriptionState, subscriptionStateChanged } from "@/lib/stripe-subscription-state";
import {
  computeCoverageWithNewSubscription,
  computeOwnerCoverage,
  hasContractInProgress,
  isImplicitTrialRunning,
  isLivePaidSubscription,
  societiesLosingCoverage,
  loadOwnerScopeForSociety,
  loadOwnerScopeForUser,
  societyCountLabel,
  isCancellationScheduled,
  simulateFinalState,
  formatEndDate,
  type CoverageDb,
  type CoverageSociety,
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
 * La société qui sera créée et rattachée au Proprietaire `proprietaireId` sera-t-elle
 * exemptée de facturation (même règle que `isSocietyBillingExempt`) ? Décision « Laisser
 * passer » du 16/12/2026 : une telle société ne compte pas dans le quota et peut être
 * créée même formule complète — à savoir AVANT le contrôle du quota.
 */
export async function willSocietyBeBillingExempt(proprietaireId: string | null | undefined): Promise<boolean> {
  if (!proprietaireId || !normalizeSiret(env.PA_MANDATAIRE_SIRET)) return false;
  try {
    const prop = await prisma.proprietaire.findUnique({
      where: { id: proprietaireId },
      select: { siret: true, userId: true },
    });
    if (!isMandataireSiret(prop?.siret)) return false;
    return await isUserSuperAdmin(prop?.userId);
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
  /**
   * Création autorisée grâce aux quotas additionnés d'une période de coexistence, mais
   * au-delà de la formule de l'état final : avertissement à accepter (décision
   * « Additionner, prévenir » du 17/12/2026).
   */
  endOfPeriodWarning?: string;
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
export async function checkSocietyLimit(userId: string, db?: CoverageDb): Promise<SocietyLimitCheck> {
  const scope = await loadOwnerScopeForUser(userId, db);

  // Sociétés exemptées (groupe mandataire) : gratuites et hors quota (hors de
  // `scope.societies`), mais elles ne donnent aucun droit de création supplémentaire
  // (décision « Quota normal » du 16/12/2026). Le contrôle est refait tel quel sous le
  // verrou du propriétaire (`reserveOwnedSocietySlot`).
  const count = scope.societies.length;
  const { coverage } = scope;
  if (coverage.planId) {
    const planName = PLANS[coverage.planId].name;
    if (coverage.quota === -1 || count < coverage.quota) {
      const endOfPeriodWarning = creationEndOfPeriodWarning(scope);
      return { allowed: true, coveredBySubscription: true, ...(endOfPeriodWarning ? { endOfPeriodWarning } : {}) };
    }
    return {
      allowed: false,
      message: `Votre formule ${planName} couvre ${societyCountLabel(coverage.quota)} et vous en avez déjà ${count}. Passez à la formule supérieure depuis Compte › Abonnement pour créer une nouvelle société.`,
    };
  }
  if (count === 0) return { allowed: true, coveredBySubscription: false };
  return {
    allowed: false,
    message: "Sans abonnement payant, une seule société peut être créée, avec son essai gratuit de 14 jours. Souscrivez une formule depuis Compte › Abonnement pour créer d'autres sociétés.",
  };
}

// ─── Avertissements de fin de période (décision « Additionner, prévenir ») ──
//
// Pendant la coexistence de deux contrats (rattachement « Autoriser dès résiliation »),
// les quotas s'additionnent : création, lots, utilisateurs et formule effective sont
// accordés sur la couverture provisoire. Quand le geste dépasse l'état final
// (`simulateFinalState` : contrats à résiliation programmée terminés), l'action exige
// l'accord de l'utilisateur sur l'avertissement ci-dessous. À la fin de la période, la
// règle de l'état final s'applique d'elle-même (lecture seule selon l'ordre de
// couverture, plafonds de la formule restante).

/** Noms des sociétés dont le contrat se termine, pour les avertissements. */
function endingNames(scope: OwnerScope, ids: string[]): string {
  const names = ids.map((id) => scope.societies.find((s) => s.id === id)?.name).filter(Boolean).map((n) => `« ${n} »`);
  return names.join(", ");
}

/** Nouvelle société couverte pendant la période mais pas dans l'état final. */
function creationEndOfPeriodWarning(scope: OwnerScope): string | null {
  const NEW_ID = "__nouvelle_societe__";
  const added: CoverageSociety = { id: NEW_ID, name: "", createdAt: new Date(), subscription: null };
  const final = simulateFinalState([...scope.societies, added]);
  if (final.endingIds.length === 0) return null;
  const finalCoverage = computeOwnerCoverage(final.societies);
  if (finalCoverage.coveredIds.has(NEW_ID)) return null;
  const date = formatEndDate(final.firstEnd);
  // Seul(s) contrat(s) en cours, tous en résiliation programmée : pas de coexistence,
  // l'abonnement prend fin pour toutes les sociétés (relecture R17).
  if (!finalCoverage.planId) {
    return `Votre abonnement (celui de ${endingNames(scope, final.endingIds)}) est résilié et prend fin le ${date} : la nouvelle société est couverte d'ici là, puis, comme vos autres sociétés, elle sera en lecture seule (données conservées) tant que vous ne souscrivez pas une nouvelle formule depuis Compte › Abonnement.`;
  }
  return `Au-delà de votre formule après le ${date} : la nouvelle société est couverte d'ici là grâce à l'abonnement de ${endingNames(scope, final.endingIds)}, dont la résiliation est programmée ; elle passe après vos autres sociétés, dont ${endingNames(scope, final.endingIds)}. Après le ${date}, votre formule ${PLANS[finalCoverage.planId].name} couvrira ${societyCountLabel(finalCoverage.quota)} : elle sera en lecture seule (données conservées) tant que vous ne passez pas à une formule supérieure.`;
}

/**
 * Ajout de `adding` lots ou d'un utilisateur dans `societyId` au-delà des plafonds de la
 * formule de l'état final (la société restant couverte) : avertissement à accepter, sinon
 * null. Société non couverte à la fin : elle passera en lecture seule de toute façon
 * (avertissement donné au rattachement ou à la création), rien de plus ici.
 */
async function usageEndOfPeriodWarning(
  societyId: string,
  kind: "lots" | "users",
  adding: number,
  announcedAdding: number = adding
): Promise<string | null> {
  const scope = await loadOwnerScopeForSociety(societyId);
  if (!scope || !scope.coverage.coveredIds.has(societyId)) return null;
  const final = simulateFinalState(scope.societies);
  if (final.endingIds.length === 0) return null;
  const finalCoverage = computeOwnerCoverage(final.societies);
  if (!finalCoverage.planId || !finalCoverage.coveredIds.has(societyId)) return null;
  const limits = PLANS[finalCoverage.planId];
  const max = kind === "lots" ? limits.maxLots : limits.maxUsers;
  if (max === -1) return null;
  const used = kind === "lots"
    ? await prisma.lot.count({ where: { building: { societyId } } })
    : await prisma.userSociety.count({ where: { societyId } });
  if (used + adding <= max) return null;
  const date = formatEndDate(final.firstEnd);
  const name = scope.societies.find((s) => s.id === societyId)?.name ?? "";
  const unit = kind === "lots" ? "lots" : "utilisateurs";
  const total = used + Math.max(adding, announcedAdding);
  return `Au-delà de votre formule après le ${date} : d'ici là, l'abonnement de ${endingNames(scope, final.endingIds)}, dont la résiliation est programmée, s'ajoute au vôtre ; ensuite, la formule ${limits.name} autorise ${max} ${unit} par société et « ${name} » en comptera ${total}. Rien ne sera supprimé, mais aucun ${kind === "lots" ? "lot" : "utilisateur"} ne pourra plus être ajouté après cette date tant que vous ne passez pas à une formule supérieure.`;
}

/**
 * Lots : avertissement de fin de période (null si le geste reste dans la formule de l'état
 * final). `adding` : lots créés par ce geste (seuil de la question) ; `announcedAdding` :
 * lots que la série ajoutera encore, ce geste compris — seulement pour le total annoncé
 * (décision « Question au dépassement » du 17/12/2026 : la question tombe au lot qui
 * franchit le plafond, avec le total recalculé à ce moment-là).
 */
export async function lotEndOfPeriodWarning(societyId: string, adding = 1, announcedAdding = adding): Promise<string | null> {
  return usageEndOfPeriodWarning(societyId, "lots", adding, announcedAdding);
}

/** Utilisateurs : avertissement de fin de période (null si le geste reste dans la formule de l'état final). */
export async function userEndOfPeriodWarning(societyId: string): Promise<string | null> {
  return usageEndOfPeriodWarning(societyId, "users", 1);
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
 * Un contrat Stripe du propriétaire impayé, incomplet ou en fin d'essai est relu chez
 * Stripe avant de décider (webhook manqué) — celui de la société qui le porte.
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
  const scope = await loadOwnerScopeForSociety(societyId);
  // Périmètre illisible (société introuvable) : la société ne dépend que de sa propre fiche.
  let societies: CoverageSociety[] = scope?.societies
    ?? (subscription ? [{ id: societyId, name: "", createdAt: new Date(0), subscription }] : []);

  // Couverture calculée d'abord (relecture R12, points 8 et 9). Seuls les contrats du
  // propriétaire dont l'état peut avoir changé sans webhook sont relus chez Stripe :
  // impayé ou incomplet (paiement peut-être régularisé), essai Stripe dont la fin est
  // passée. La relecture porte sur la société qui porte le contrat — la société de
  // facturation — et non sur la société couverte consultée. Jamais de relecture pour
  // une fiche résiliée (CANCELED) ni pour un abonnement ACTIVE.
  const now = new Date();
  // Au plus une relecture par contrat et par intervalle (relecture R13) : dans le cas
  // hérité impayé, les contrôles successifs des sociétés du propriétaire ne relisent pas
  // chacun le même contrat chez Stripe.
  const stale = societies.filter((s) => needsStripeRefresh(s.subscription, now) && claimStripeRefresh(s.subscription!.stripeSubscriptionId!, now));
  if (stale.length > 0) {
    const refreshed = new Map<string, SubscriptionRow>();
    for (const s of stale) {
      // Relecture notée seulement si elle a réussi (relecture R14, point 5) : un échec
      // Stripe laisse le contrôle suivant relire, sans attendre l'intervalle.
      let succeeded = false;
      try {
        const row = s.id === societyId && subscription
          ? subscription
          : await prisma.subscription.findUnique({ where: { societyId: s.id } });
        if (row?.stripeSubscriptionId) {
          const result = await refreshFromStripe(row);
          refreshed.set(s.id, result.row);
          succeeded = result.ok;
        }
      } finally {
        if (!succeeded) forgetStripeRefresh(s.subscription!.stripeSubscriptionId!);
      }
    }
    societies = societies.map((s) => {
      const row = refreshed.get(s.id);
      return row
        ? { ...s, subscription: { planId: row.planId, status: row.status, stripeSubscriptionId: row.stripeSubscriptionId, trialEnd: row.trialEnd } }
        : s;
    });
    if (subscription && refreshed.has(societyId)) subscription = refreshed.get(societyId)!;
  }
  const coverage = stale.length > 0 || !scope ? computeOwnerCoverage(societies) : scope.coverage;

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
  const ownerPastDue = societies.some((s) => s.subscription?.status === "PAST_DUE");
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

/** Intervalle minimal entre deux relectures Stripe d'un même contrat (par instance du serveur). */
const STRIPE_REFRESH_INTERVAL_MS = 60_000;
const lastStripeRefresh = new Map<string, number>();

/**
 * true si le contrat peut être relu maintenant. La relecture est notée dès ce moment
 * (deux contrôles simultanés ne relisent pas tous deux le même contrat), puis oubliée
 * par `forgetStripeRefresh` si elle échoue.
 */
function claimStripeRefresh(stripeSubscriptionId: string, now: Date): boolean {
  const last = lastStripeRefresh.get(stripeSubscriptionId);
  if (last !== undefined && now.getTime() - last < STRIPE_REFRESH_INTERVAL_MS) return false;
  if (lastStripeRefresh.size > 5000) lastStripeRefresh.clear();
  lastStripeRefresh.set(stripeSubscriptionId, now.getTime());
  return true;
}

/** Relecture en échec : le contrôle suivant pourra relire le contrat. */
function forgetStripeRefresh(stripeSubscriptionId: string): void {
  lastStripeRefresh.delete(stripeSubscriptionId);
}

/** Tests : oublie les relectures notées. */
export function resetStripeRefreshThrottle(): void {
  lastStripeRefresh.clear();
}

/**
 * Contrat Stripe à relire avant de décider de l'accès : lié à Stripe, ni ACTIVE ni
 * résilié, et soit impayé/incomplet, soit en essai Stripe dont la fin est passée.
 */
function needsStripeRefresh(sub: CoverageSociety["subscription"], now: Date): boolean {
  if (!sub?.stripeSubscriptionId) return false;
  if (sub.status === "ACTIVE" || sub.status === "CANCELED") return false;
  if (sub.status === "TRIALING") return Boolean(sub.trialEnd && sub.trialEnd.getTime() <= now.getTime());
  return true;
}

/**
 * Relit chez Stripe un abonnement lié non ACTIVE et enregistre l'état relu (statut,
 * formule, prix, dates — `stripeSubscriptionState`). Écriture conditionnelle : si un
 * webhook a remplacé l'abonnement courant entre-temps, rien n'est recopié. En cas
 * d'erreur Stripe, la ligne de la base est rendue telle quelle.
 */
async function refreshFromStripe(subscription: SubscriptionRow): Promise<{ row: SubscriptionRow; ok: boolean }> {
  try {
    const stripeSub = await getStripe().subscriptions.retrieve(subscription.stripeSubscriptionId!);
    const state = stripeSubscriptionState(stripeSub, subscription.planId);
    if (!subscriptionStateChanged(subscription, state)) return { row: subscription, ok: true };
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
    return { row: (result?.count ?? 0) > 0 ? { ...subscription, ...data } : subscription, ok: true };
  } catch {
    // En cas d'erreur Stripe, continuer avec les données locales
    return { row: subscription, ok: false };
  }
}

/**
 * Le 2FA est-il obligatoire pour cet utilisateur ? Oui s'il administre (ADMIN_SOCIETE ou
 * SUPER_ADMIN) une société dont la formule EFFECTIVE est Enterprise : société couverte
 * par l'abonnement Enterprise de son propriétaire (`computeOwnerCoverage`, relecture R12
 * point 10), ou essai en cours inscrit en Enterprise sur sa propre fiche.
 */
export async function requiresTwoFactor(userId: string): Promise<boolean> {
  // Lecture ciblée (appelée par le gabarit de chaque page tant que le 2FA n'est pas
  // activé) : rôle, propriétaire et abonnement seulement.
  const memberships = await prisma.userSociety.findMany({
    where: { userId },
    select: {
      role: true,
      societyId: true,
      society: {
        select: {
          ownerId: true,
          isDemo: true,
          subscription: { select: { planId: true, status: true, stripeSubscriptionId: true, trialEnd: true } },
        },
      },
    },
  });

  // L'obligation 2FA Enterprise ne s'applique qu'aux rôles d'administration
  // (ADMIN_SOCIETE / SUPER_ADMIN). Les COMPTABLE, GESTIONNAIRE et LECTURE
  // ne sont pas forcés à activer le 2FA, même si une de leurs sociétés
  // est sous plan Enterprise.
  const admin = (memberships ?? []).filter((m) => ["ADMIN_SOCIETE", "SUPER_ADMIN"].includes(m.role) && !m.society?.isDemo);
  const scopes = new Map<string, OwnerScope>();
  for (const m of admin) {
    const own = (m.society?.subscription ?? null) as CoverageSociety["subscription"];
    // Essai en cours inscrit en Enterprise sur la fiche de la société.
    if (own?.planId === "ENTERPRISE" && isImplicitTrialRunning(own)) return true;
    const societyId = m.societyId ?? "";
    const ownerId = m.society?.ownerId ?? null;
    let coverage: OwnerCoverage;
    if (ownerId) {
      if (!scopes.has(ownerId)) scopes.set(ownerId, await loadOwnerScopeForUser(ownerId));
      coverage = scopes.get(ownerId)!.coverage;
      // Société absente du périmètre (exemptée) : sa propre fiche seule.
      if (!coverage.societies.some((l) => l.societyId === societyId)) {
        coverage = computeOwnerCoverage(own ? [{ id: societyId, name: "", createdAt: new Date(0), subscription: own }] : []);
      }
    } else {
      coverage = computeOwnerCoverage(own ? [{ id: societyId, name: "", createdAt: new Date(0), subscription: own }] : []);
    }
    if (coverage.planId === "ENTERPRISE" && coverage.coveredIds.has(societyId)) return true;
  }
  return false;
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
  /**
   * Résiliation : sociétés couvertes aujourd'hui qui le resteront grâce à un autre
   * abonnement en cours du propriétaire (cas hérité) — distingue « couverture maintenue »
   * de « aucune société couverte » (audit A532).
   */
  stillCoveredCount?: number;
}

/**
 * Lots et utilisateurs de chaque société couverte dans la simulation `after`, comparés
 * aux plafonds de la formule appliquée (contrôle commun au changement de formule, à la
 * première souscription et au réabonnement — audit A533).
 */
/** Client de lecture des conséquences : `prisma`, ou la transaction du verrou du propriétaire (relecture R13). */
export type ImpactDb = Pick<Prisma.TransactionClient, "society" | "lot" | "userSociety">;

async function coveredUsageMessages(
  after: OwnerCoverage,
  planId: PlanId,
  label: (line: { societyId: string; name: string }) => string | null,
  db: ImpactDb = prisma
): Promise<string[]> {
  const messages: string[] = [];
  const limits = PLANS[planId];
  for (const line of after.societies.filter((s) => s.covered)) {
    const name = label(line) ?? "une société dont vous n'êtes pas membre";
    if (limits.maxLots !== -1) {
      const lots = await db.lot.count({ where: { building: { societyId: line.societyId } } });
      if (lots > limits.maxLots) messages.push(`${name} : ${lots} lots (limite de la formule ${limits.name} : ${limits.maxLots}).`);
    }
    if (limits.maxUsers !== -1) {
      const users = await db.userSociety.count({ where: { societyId: line.societyId } });
      if (users > limits.maxUsers) messages.push(`${name} : ${users} utilisateurs (limite de la formule ${limits.name} : ${limits.maxUsers}).`);
    }
  }
  return messages;
}

async function visibleSocietyIds(viewerUserId: string, societyIds: string[], db: ImpactDb = prisma): Promise<Set<string>> {
  if (societyIds.length === 0) return new Set();
  const memberships = (await db.userSociety.findMany({
    where: { userId: viewerUserId, societyId: { in: societyIds } },
    select: { societyId: true },
  })) ?? [];
  return new Set(memberships.map((m) => m.societyId));
}

export async function computePlanChangeImpact(
  societyId: string,
  targetPlanId: PlanId | null,
  viewerUserId: string,
  db: ImpactDb = prisma
): Promise<PlanChangeImpact> {
  const scope = await loadOwnerScopeForSociety(societyId, db);
  if (!scope) return { blocked: false, messages: [], readOnlySocieties: [], otherReadOnlyCount: 0 };

  // Contrat en cours mais impayé (PAST_DUE, UNPAID, INCOMPLETE, suspendu) : il est
  // considéré « en cours » AVANT et APRÈS la simulation, sinon la rétrogradation d'un
  // abonnement impayé échapperait au contrôle du quota (relecture R12, point 1 ; audit
  // A534) — les sociétés seraient réactivées hors plafond dès le paiement régularisé.
  const simulated = scope.societies.map((s) =>
    s.id === societyId && s.subscription && hasContractInProgress(s.subscription) && !isLivePaidSubscription(s.subscription)
      ? { ...s, subscription: { ...s.subscription, status: "ACTIVE" } }
      : s
  );
  const before = computeOwnerCoverage(simulated);

  // État final (relecture R15, décision « Additionner, prévenir » du 17/12/2026) : tout
  // autre contrat du propriétaire dont la résiliation est programmée est simulé terminé,
  // QUELLE QUE SOIT sa date (`simulateFinalState`, source unique — résiliation A532
  // comprise : un contrat à résiliation programmée n'est jamais compté comme une
  // couverture durable).
  const final = simulateFinalState(simulated, societyId);
  const finalAfter = computeOwnerCoverage(final.societies, { societyId, planId: targetPlanId });

  const visible = await visibleSocietyIds(viewerUserId, scope.societies.map((s) => s.id), db);
  const label = (s: { societyId: string; name: string }) => (visible.has(s.societyId) ? `« ${s.name} »` : null);
  const describe = (lines: { societyId: string; name: string }[]) => {
    const named = lines.map(label).filter((n): n is string => n !== null);
    const others = lines.length - named.length;
    return [
      ...named,
      ...(others > 0 ? [`${others} autre${others > 1 ? "s" : ""} société${others > 1 ? "s" : ""} dont vous n'êtes pas membre`] : []),
    ].join(", ");
  };

  if (targetPlanId === null) {
    const losing = societiesLosingCoverage(before, finalAfter);
    const readOnlySocieties = losing.filter((s) => visible.has(s.societyId)).map((s) => s.name);
    const stillCoveredCount = before.societies.filter((s) => s.covered && finalAfter.coveredIds.has(s.societyId)).length;
    return { blocked: false, messages: [], readOnlySocieties, otherReadOnlyCount: losing.length - readOnlySocieties.length, stillCoveredCount };
  }

  // Changement de formule : conséquences pendant la période (quotas additionnés) ET sur
  // l'état final. À la fin de la période, seules comptent les pertes CAUSÉES par le
  // changement (état final avec la formule actuelle comparé à l'état final avec la
  // formule visée) : la fin programmée d'un autre contrat n'est pas imputée au changement.
  const provisionalAfter = computeOwnerCoverage(simulated, { societyId, planId: targetPlanId });
  const losingNow = societiesLosingCoverage(before, provisionalAfter);
  const finalBefore = computeOwnerCoverage(final.societies);
  const losingNowIds = new Set(losingNow.map((l) => l.societyId));
  const losingAtEnd = final.endingIds.length > 0
    ? societiesLosingCoverage(finalBefore, finalAfter).filter((l) => !losingNowIds.has(l.societyId))
    : [];
  const losing = [...losingNow, ...losingAtEnd];

  const readOnlySocieties = losing.filter((s) => visible.has(s.societyId)).map((s) => s.name);
  const otherReadOnlyCount = losing.length - readOnlySocieties.length;

  const messages: string[] = [];
  const targetName = PLANS[targetPlanId].name;
  const endDate = formatEndDate(final.firstEnd);
  if (losingNow.length > 0) {
    messages.push(
      `La formule ${targetName} couvre ${societyCountLabel(provisionalAfter.quota)} ; votre compte en compte ${scope.societies.length}. Ne seraient plus couvertes : ${describe(losingNow)}.`
    );
  }
  if (losingAtEnd.length > 0) {
    messages.push(
      `Après le ${endDate} (fin des abonnements dont la résiliation est programmée), la formule ${targetName} couvrirait ${societyCountLabel(finalAfter.quota)} ; ne seraient plus couvertes : ${describe(losingAtEnd)}.`
    );
  }

  // Lots et utilisateurs de chaque société couverte, selon la formule appliquée pendant la
  // période (quotas additionnés), puis selon celle de l'état final.
  messages.push(...(await coveredUsageMessages(provisionalAfter, provisionalAfter.planId ?? targetPlanId, label, db)));
  if (final.endingIds.length > 0 && finalAfter.planId) {
    const now = new Set(messages);
    for (const m of await coveredUsageMessages(finalAfter, finalAfter.planId, label, db)) {
      if (!now.has(m)) messages.push(`Après le ${endDate} : ${m}`);
    }
  }

  return { blocked: messages.length > 0, messages, readOnlySocieties, otherReadOnlyCount };
}

/**
 * Nouvelle souscription de `planId` sur `societyId` (première souscription ou
 * réabonnement, sans contrat en cours) : sociétés du propriétaire qui resteront en
 * lecture seule parce que la formule ne les couvre pas (décision du 16/12/2026
 * « Autoriser » : souscriptible, l'écran prévient avant le paiement), et plafonds de
 * lots et d'utilisateurs de CHAQUE société qui deviendra couverte (audit A533 : même
 * contrôle que le changement de formule ; tout dépassement bloque).
 */
export async function computeNewSubscriptionImpact(
  societyId: string,
  planId: PlanId,
  viewerUserId: string
): Promise<PlanChangeImpact> {
  const scope = await loadOwnerScopeForSociety(societyId);
  if (!scope) {
    const fit = await checkUsageFitsPlan(societyId, planId);
    return { blocked: !fit.allowed, messages: fit.message ? [fit.message] : [], readOnlySocieties: [], otherReadOnlyCount: 0 };
  }
  const after = computeCoverageWithNewSubscription(scope.societies, societyId, planId);
  const visible = await visibleSocietyIds(viewerUserId, scope.societies.map((s) => s.id));
  const label = (s: { societyId: string; name: string }) => (visible.has(s.societyId) ? `« ${s.name} »` : null);
  const messages = await coveredUsageMessages(after, after.planId ?? planId, label);
  if (messages.length > 0) {
    messages.push(`Choisissez une formule supérieure ou réduisez votre utilisation avant de souscrire.`);
  }
  const uncovered = after.societies.filter((s) => !s.covered);
  const readOnlySocieties = uncovered.filter((s) => visible.has(s.societyId)).map((s) => s.name);
  return {
    blocked: messages.length > 0,
    messages,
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

// ─── Rattachement d'une société existante (claimSociety) ─────────────────────

/** Conséquences du rattachement de `societyId` aux sociétés de `userId`. */
export interface ClaimImpact {
  /** false : rattachement refusé (second abonnement, seconde société sans abonnement, plafonds dépassés). */
  allowed: boolean;
  /** La société rattachée sera couverte (ou garde son propre accès). */
  covered: boolean;
  /** Avertissement à accepter avant validation (rattachement en lecture seule), ou motif du refus. */
  message?: string;
  /**
   * Le rattachement exige l'accord de l'utilisateur sur `message` (contrôlé par le
   * serveur) : société non couverte, ou couverte seulement jusqu'à la fin de la période
   * de coexistence (relecture R15, I1).
   */
  requiresAcceptance?: boolean;
  /**
   * Nature de l'avertissement à accepter (relecture R19, I-1) : l'écran renvoie celle qu'il
   * a fait accepter, et le serveur redemande l'accord si elle a changé sous le verrou
   * (« readOnly » : rattachée en lecture seule ; « coveredUntil » : couverte jusqu'à la
   * fin de la période de coexistence, puis en lecture seule).
   */
  warning?: ClaimWarning;
}

/** Avertissement de rattachement à accepter (voir `ClaimImpact.warning`). */
export type ClaimWarning = "readOnly" | "coveredUntil";

/** Lots et utilisateurs d'une société (plafonds au rattachement). */
async function societyUsage(db: ImpactDb, societyId: string): Promise<{ lots: number; users: number }> {
  const [lots, users] = await Promise.all([
    db.lot.count({ where: { building: { societyId } } }),
    db.userSociety.count({ where: { societyId } }),
  ]);
  return { lots: lots ?? 0, users: users ?? 0 };
}

/**
 * Usage maximal par société parmi `societyIds` (lots et utilisateurs pris séparément) :
 * la formule nécessaire doit contenir toutes les sociétés qui deviendraient couvertes,
 * y compris celles aujourd'hui en lecture seule (relecture R21, m-2).
 */
async function maxSocietyUsage(db: ImpactDb, societyIds: string[]): Promise<{ lots: number; users: number }> {
  const usages = await Promise.all(societyIds.map((id) => societyUsage(db, id)));
  return usages.reduce((m, u) => ({ lots: Math.max(m.lots, u.lots), users: Math.max(m.users, u.users) }), { lots: 0, users: 0 });
}

const PLAN_ORDER: PlanId[] = ["STARTER", "PRO", "ENTERPRISE"];

/** Plus petite formule qui couvre `societies` sociétés et contient ces lots et utilisateurs. */
function requiredPlan(societies: number, usage: { lots: number; users: number }): PlanId {
  const fits = (n: number, max: number) => max === -1 || n <= max;
  return PLAN_ORDER.find((id) => {
    const p = PLANS[id];
    return fits(societies, p.maxSocieties) && fits(usage.lots, p.maxLots) && fits(usage.users, p.maxUsers);
  }) ?? "ENTERPRISE";
}

/** Plafonds de `planId` dépassés par `usage` (« 60 lots (limite : 50) »), vide sinon. */
function overLimits(planId: PlanId, usage: { lots: number; users: number }): string[] {
  const limits = PLANS[planId];
  const over: string[] = [];
  if (limits.maxLots !== -1 && usage.lots > limits.maxLots) over.push(`${usage.lots} lots (limite : ${limits.maxLots})`);
  if (limits.maxUsers !== -1 && usage.users > limits.maxUsers) over.push(`${usage.users} utilisateurs (limite : ${limits.maxUsers})`);
  return over;
}

/**
 * Rattachement d'une société sans propriétaire — décision « Toujours en dernier » du
 * 16/12/2026 : la société rattachée reçoit une date de rattachement (`ownerAttachedAt`)
 * et passe APRÈS toutes les autres dans l'ordre de couverture ; elle ne déloge jamais
 * une société déjà couverte. Sans place dans la formule, elle est rattachée en lecture
 * seule, avertissement accepté (`message`, contrôlé par le serveur).
 * Refus (relecture R13) :
 * - la société porte son propre contrat en cours, sans résiliation programmée, alors que
 *   le propriétaire en a déjà un (second abonnement, même règle que
 *   `startNewSubscription`) — accepté dès que la résiliation est programmée (décision
 *   « Autoriser dès résiliation » du 17/12/2026) ;
 * - le propriétaire n'a aucun contrat en cours, possède déjà une société, et la société
 *   rattachée n'apporte pas d'abonnement payant (règle « une seule société à l'essai ») ;
 * - la société, couverte, dépasse les plafonds de lots ou d'utilisateurs de la formule
 *   qui s'appliquera à elle (décision « Refuser » du 17/12/2026).
 * `db` : relecture sous le verrou de facturation du propriétaire.
 */
export async function computeClaimImpact(userId: string, societyId: string, db?: ImpactDb): Promise<ClaimImpact> {
  const client = db ?? prisma;
  const scope = await loadOwnerScopeForUser(userId, db);
  const claimed = await client.society.findUnique({
    where: { id: societyId },
    select: {
      id: true,
      name: true,
      createdAt: true,
      isDemo: true,
      subscription: { select: { planId: true, status: true, stripeSubscriptionId: true, trialEnd: true, cancelAt: true, currentPeriodEnd: true } },
    },
  });
  if (!claimed || claimed.isDemo || scope.societies.some((s) => s.id === societyId)) return { allowed: true, covered: true };
  const name = claimed.name ?? "";
  const claimedSub = claimed.subscription ?? null;
  const ownerHasContract = scope.societies.some((s) => hasContractInProgress(s.subscription));

  // Décision « Autoriser dès résiliation » (17/12/2026) : un contrat propre dont la
  // résiliation est programmée (date de fin connue) n'empêche plus le rattachement ;
  // jusqu'à la fin de la période, les deux contrats coexistent (quotas additionnés,
  // comme le cas hérité), puis la société prend sa place dans l'ordre de rattachement.
  if (ownerHasContract && hasContractInProgress(claimedSub) && !isCancellationScheduled(claimedSub)) {
    return {
      allowed: false,
      covered: false,
      message: `« ${name} » porte son propre abonnement en cours, et votre compte en a déjà un : un seul abonnement par propriétaire. Résiliez l'abonnement de « ${name} » (il reste actif jusqu'à la fin de la période payée) : le rattachement est possible dès que la résiliation est programmée.`,
    };
  }
  if (!ownerHasContract && scope.societies.length > 0 && !isLivePaidSubscription(claimedSub)) {
    return {
      allowed: false,
      covered: false,
      message: "Sans abonnement payant, une seule société peut être gérée, avec son essai gratuit de 14 jours. Souscrivez une formule depuis Compte › Abonnement pour rattacher d'autres sociétés.",
    };
  }

  // Impayé (PAST_DUE, UNPAID, INCOMPLETE) : le contrat en cours est contrôlé comme
  // payé pour les plafonds et les avertissements (décision « Contrôler comme payé » du
  // 17/12/2026, comme `computePlanChangeImpact`, A534) — sinon la société serait
  // rattachée sans contrôle, puis couverte hors plafonds dès le paiement régularisé.
  const asPaid = <T extends { subscription: CoverageSociety["subscription"] }>(soc: T): T =>
    soc.subscription && hasContractInProgress(soc.subscription) && !isLivePaidSubscription(soc.subscription)
      ? { ...soc, subscription: { ...soc.subscription, status: "ACTIVE" } }
      : soc;
  const owned = scope.societies.map(asPaid);
  const added: CoverageSociety = asPaid({
    id: claimed.id,
    name,
    createdAt: claimed.createdAt ?? new Date(),
    ownerAttachedAt: new Date(),
    subscription: claimedSub,
  });
  const after = computeOwnerCoverage([...owned, added]);
  const covered = after.coveredIds.has(societyId);
  if (!covered && after.planId) {
    // Lecture seule faute de place (décision « Accepter, formule requise » du 17/12/2026) :
    // l'avertissement nomme la formule nécessaire et les plafonds dépassés.
    const planName = PLANS[after.planId].name;
    const usage = await societyUsage(client, societyId);
    const allUsage = await maxSocietyUsage(client, [...owned.map((o) => o.id), societyId]);
    const needed = PLANS[requiredPlan(owned.length + 1, allUsage)].name;
    const over = overLimits(after.planId, usage);
    const requirement = over.length > 0
      ? `« ${name} » compte ${over.join(" et ")} : il faut la formule ${needed} pour la rendre modifiable.`
      : `Pour la rendre modifiable, il faut la formule ${needed}.`;
    return {
      allowed: true,
      covered: false,
      requiresAcceptance: true,
      warning: "readOnly",
      message: `Votre formule ${planName} couvre ${societyCountLabel(after.quota)}, toutes déjà utilisées : « ${name} » sera rattachée en lecture seule (données conservées). ${requirement}`,
    };
  }
  // État final (relecture R15, I1) : couverte pendant la période grâce aux quotas
  // additionnés, mais plus à la fin des contrats dont la résiliation est programmée
  // (dont le sien) — avertissement à accepter.
  if (covered) {
    const final = simulateFinalState([...owned, added]);
    const ending = final.endingIds.length > 0;
    const finalCoverage = ending ? computeOwnerCoverage(final.societies) : after;
    const coveredAtEnd = finalCoverage.coveredIds.has(societyId);
    // Plafonds de lots et d'utilisateurs (décision « Refuser » du 17/12/2026, en
    // coexistence comme hors coexistence, y compris pour la propre formule de la
    // société) : formule qui s'appliquera à elle — celle de l'état final si elle y reste
    // couverte, sinon la formule actuelle.
    const limitPlan = coveredAtEnd ? finalCoverage.planId : after.planId;
    if (limitPlan) {
      const usage = await societyUsage(client, societyId);
      const over = overLimits(limitPlan, usage);
      if (over.length > 0) {
        const planName = PLANS[limitPlan].name;
        const ownPlan = !ownerHasContract && isLivePaidSubscription(claimedSub);
        const which = ownPlan
          ? `de sa propre formule ${planName} (son abonnement)`
          : ending && coveredAtEnd
            ? `de la formule ${planName} qui s'appliquera à elle après le ${formatEndDate(final.firstEnd)}`
            : `de la formule ${planName} qui s'appliquera à elle`;
        const neededUsage = ownPlan ? usage : await maxSocietyUsage(client, [...owned.map((o) => o.id), societyId]);
        const needed = PLANS[requiredPlan(ownPlan ? 1 : owned.length + 1, neededUsage)].name;
        return {
          allowed: false,
          covered: false,
          message: `« ${name} » compte ${over.join(" et ")}, au-delà des plafonds ${which} : il faut la formule ${needed}. Changez de formule avant de la rattacher.`,
        };
      }
    }
    if (ending && !coveredAtEnd) {
      const date = formatEndDate(final.firstEnd);
      const planText = finalCoverage.planId
        ? `votre formule ${PLANS[finalCoverage.planId].name} couvrira ${societyCountLabel(finalCoverage.quota)}, et « ${name} » passe après vos autres sociétés`
        : "aucun abonnement ne restera en cours";
      return {
        allowed: true,
        covered: true,
        requiresAcceptance: true,
        warning: "coveredUntil",
        message: `« ${name} » sera couverte jusqu'au ${date}, puis en lecture seule (données conservées) : à cette date, ${planText}. Passez à une formule supérieure pour la garder modifiable.`,
      };
    }
  }
  return { allowed: true, covered: covered || isImplicitTrialRunning(claimedSub) };
}
