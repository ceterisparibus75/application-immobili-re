/**
 * Couverture des sociétés par l'abonnement de leur propriétaire — modèle « un
 * abonnement par propriétaire, sans prêt » (décision du 16/12/2026).
 *
 * SOURCE UNIQUE : l'accès en écriture (`checkSubscriptionActive`), la formule effective
 * (lots, utilisateurs, API, signature), la création de société (`checkSocietyLimit`),
 * la rétrogradation et l'écran de résiliation passent tous par `computeOwnerCoverage`.
 *
 * Règles :
 * 1. Le payeur est le propriétaire du compte (`Society.ownerId`). Son abonnement est
 *    rattaché à une « société de facturation » (celle qui porte l'abonnement Stripe).
 * 2. L'abonnement couvre SES sociétés (même `ownerId`) et elles seules, jusqu'au quota
 *    de la formule : Starter 1, Pro 3, Enterprise illimité. Ordre : la société de
 *    facturation d'abord, puis les autres par date de rattachement au propriétaire
 *    (`ownerAttachedAt`, posée par claimSociety), sinon date de création, croissante —
 *    une société rattachée passe donc toujours après les autres. Une société
 *    d'un autre propriétaire n'est jamais couverte. Une société sans propriétaire
 *    (`ownerId` vide, données anciennes) ne dépend que de son propre abonnement.
 * 3. Abonnement « en cours » = statut ACTIVE, ou période d'essai Stripe (TRIALING avec
 *    abonnement Stripe). PAST_DUE n'en est pas un : lecture seule dès le premier échec
 *    de paiement (décision « Couper dès l'échec »). CANCELED, UNPAID, INCOMPLETE non plus.
 * 4. Cas hérité (plusieurs abonnements en cours pour un même propriétaire, créés avant
 *    cette règle) : les quotas de sociétés S'ADDITIONNENT (illimité si l'un est
 *    Enterprise), la formule appliquée aux sociétés couvertes est la MEILLEURE, et les
 *    sociétés qui portent un abonnement passent avant les autres. Chaque société qui
 *    paie reste donc couverte : personne ne perd d'accès. Aucun nouvel abonnement en
 *    double ne peut plus être créé (`startNewSubscription`).
 * 5. Sociétés de démonstration et sociétés exemptées (groupe mandataire) : hors calcul,
 *    elles n'occupent aucune place.
 */
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { PLANS, type PlanId } from "@/lib/stripe";
import { isMandataireSiret } from "@/lib/proprietaire-access";

/** Rang des formules (la meilleure l'emporte). */
export const PLAN_RANK: Record<PlanId, number> = { STARTER: 1, PRO: 2, ENTERPRISE: 3 };

export interface CoverageSubscription {
  planId: string;
  status: string;
  stripeSubscriptionId: string | null;
  trialEnd: Date | null;
  /** Résiliation programmée (fin de période) : sert à simuler l'état final d'une résiliation (audit A532). */
  cancelAt?: Date | null;
  currentPeriodEnd?: Date | null;
}

export interface CoverageSociety {
  id: string;
  name: string;
  createdAt: Date;
  /** Date de rattachement au propriétaire (claimSociety) ; absente = date de création. */
  ownerAttachedAt?: Date | null;
  subscription: CoverageSubscription | null;
}

/** Rang dans l'ordre de couverture : date de rattachement, sinon date de création (décision « Toujours en dernier » du 16/12/2026). */
function orderDate(society: CoverageSociety): number {
  return (society.ownerAttachedAt ?? society.createdAt).getTime();
}

function asPlanId(planId: string | null | undefined): PlanId {
  return planId && planId in PLANS ? (planId as PlanId) : "STARTER";
}

/** Abonnement payant en cours (règle 3) : il couvre des sociétés. */
export function isLivePaidSubscription(sub: Pick<CoverageSubscription, "status" | "stripeSubscriptionId"> | null | undefined): boolean {
  if (!sub) return false;
  if (sub.status === "ACTIVE") return true;
  return sub.status === "TRIALING" && Boolean(sub.stripeSubscriptionId);
}

/**
 * Contrat encore ouvert chez Stripe, même impayé (PAST_DUE, UNPAID, INCOMPLETE) : il
 * interdit d'ouvrir un second abonnement pour le même propriétaire.
 */
export function hasContractInProgress(sub: Pick<CoverageSubscription, "status" | "stripeSubscriptionId"> | null | undefined): boolean {
  if (!sub) return false;
  if (sub.status === "ACTIVE") return true;
  return Boolean(sub.stripeSubscriptionId) && sub.status !== "CANCELED";
}

/**
 * Résiliation programmée d'un contrat encore en cours : date de fin connue (`cancelAt`,
 * écrit depuis `cancel_at` ou `cancel_at_period_end` de Stripe), pas encore passée.
 */
export function isCancellationScheduled(
  sub: Pick<CoverageSubscription, "cancelAt"> | null | undefined,
  now: Date = new Date()
): boolean {
  return Boolean(sub?.cancelAt && sub.cancelAt.getTime() > now.getTime());
}

/** Essai implicite de 14 jours en cours (sans Stripe). */
export function isImplicitTrialRunning(sub: CoverageSubscription | null | undefined, now: Date = new Date()): boolean {
  if (!sub || sub.status !== "TRIALING" || sub.stripeSubscriptionId) return false;
  return !sub.trialEnd || sub.trialEnd.getTime() > now.getTime();
}

export interface SocietyCoverageLine {
  societyId: string;
  name: string;
  covered: boolean;
  /** La société porte elle-même un abonnement en cours. */
  paying: boolean;
}

export interface OwnerCoverage {
  /** Meilleure formule en cours du propriétaire (null : aucun abonnement en cours). */
  planId: PlanId | null;
  /** Société de facturation (celle qui porte la meilleure formule). */
  billingSocietyId: string | null;
  /** Nombre de sociétés couvertes : -1 illimité, 0 sans abonnement en cours. */
  quota: number;
  /** Abonnements en cours (plus d'un : cas hérité, règle 4). */
  liveSubscriptionCount: number;
  /** Sociétés dans l'ordre de couverture. */
  societies: SocietyCoverageLine[];
  coveredIds: Set<string>;
}

/**
 * Simulation : `planId` remplace la formule de l'abonnement en cours de `societyId`
 * (rétrogradation), `null` le retire (résiliation effective).
 */
export interface CoverageOverride {
  societyId: string;
  planId: PlanId | null;
}

/** Calcul pur de la couverture d'un propriétaire (voir les règles en tête du fichier). */
export function computeOwnerCoverage(societies: CoverageSociety[], override?: CoverageOverride): OwnerCoverage {
  const byCreation = [...societies].sort((a, b) => orderDate(a) - orderDate(b) || a.id.localeCompare(b.id));

  const payers: { society: CoverageSociety; planId: PlanId }[] = [];
  for (const society of byCreation) {
    let planId: PlanId | null = isLivePaidSubscription(society.subscription) ? asPlanId(society.subscription?.planId) : null;
    if (override && override.societyId === society.id) planId = planId === null ? null : override.planId;
    if (planId) payers.push({ society, planId });
  }

  if (payers.length === 0) {
    return {
      planId: null,
      billingSocietyId: null,
      quota: 0,
      liveSubscriptionCount: 0,
      societies: byCreation.map((s) => ({ societyId: s.id, name: s.name, covered: false, paying: false })),
      coveredIds: new Set(),
    };
  }

  // Meilleure formule d'abord ; à formule égale, la société la plus ancienne (tri stable).
  const ranked = [...payers].sort((a, b) => PLAN_RANK[b.planId] - PLAN_RANK[a.planId]);
  const billing = ranked[0];
  const quota = payers.some((p) => PLANS[p.planId].maxSocieties === -1)
    ? -1
    : payers.reduce((sum, p) => sum + Math.max(1, PLANS[p.planId].maxSocieties), 0);

  const payerIds = new Set(payers.map((p) => p.society.id));
  const ordered = [
    billing.society,
    ...byCreation.filter((s) => payerIds.has(s.id) && s.id !== billing.society.id),
    ...byCreation.filter((s) => !payerIds.has(s.id)),
  ];
  const coveredIds = new Set((quota === -1 ? ordered : ordered.slice(0, quota)).map((s) => s.id));

  return {
    planId: billing.planId,
    billingSocietyId: billing.society.id,
    quota,
    liveSubscriptionCount: payers.length,
    societies: ordered.map((s) => ({ societyId: s.id, name: s.name, covered: coveredIds.has(s.id), paying: payerIds.has(s.id) })),
    coveredIds,
  };
}

// ─── État final (décision « Additionner, prévenir » du 17/12/2026) ──────────

/** Contrat en cours dont la résiliation est programmée, quelle que soit sa date : il est terminé dans l'état final. */
export function endsInFinalState(sub: CoverageSubscription | null | undefined): boolean {
  return Boolean(sub?.cancelAt) && hasContractInProgress(sub);
}

export interface FinalState {
  /** Sociétés avec chaque contrat à résiliation programmée simulé CANCELED. */
  societies: CoverageSociety[];
  /** Sociétés dont le contrat se termine dans l'état final. */
  endingIds: string[];
  /** Première date de fin parmi ces contrats (null : aucun contrat à résiliation programmée). */
  firstEnd: Date | null;
}

/**
 * État final des contrats du propriétaire (source unique, relecture R15) : tout contrat
 * en cours dont la résiliation est programmée — rattachement « Autoriser dès
 * résiliation », ou résiliation déjà demandée — est simulé terminé (CANCELED), QUELLE
 * QUE SOIT sa date. Pendant la période, les quotas s'additionnent (couverture
 * provisoire, `computeOwnerCoverage`) ; chaque geste est AUSSI contrôlé sur cet état
 * final (changement de formule, résiliation, rattachement, création, lots, utilisateurs).
 * `exceptSocietyId` : société dont la simulation fixe elle-même le contrat (changement de
 * formule ou résiliation simulés par `computeOwnerCoverage(…, override)`).
 */
export function simulateFinalState(societies: CoverageSociety[], exceptSocietyId?: string): FinalState {
  const endingIds: string[] = [];
  let firstEnd: Date | null = null;
  const result = societies.map((s) => {
    const sub = s.subscription;
    if (s.id === exceptSocietyId || !sub || !endsInFinalState(sub)) return s;
    endingIds.push(s.id);
    if (sub.cancelAt && (!firstEnd || sub.cancelAt.getTime() < firstEnd.getTime())) firstEnd = sub.cancelAt;
    return { ...s, subscription: { ...sub, status: "CANCELED" } };
  });
  return { societies: result, endingIds, firstEnd };
}

/** Date affichée dans les avertissements de fin de période (jj/mm/aaaa, heure de Paris). */
export function formatEndDate(date: Date | null): string {
  if (!date) return "la fin de la période en cours";
  return date.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric" });
}

/**
 * Simulation d'une NOUVELLE souscription de `planId` sur `societyId` (sans contrat en
 * cours) : la fiche de la société est remplacée par un abonnement en cours.
 */
export function computeCoverageWithNewSubscription(societies: CoverageSociety[], societyId: string, planId: PlanId): OwnerCoverage {
  return computeOwnerCoverage(
    societies.map((s) =>
      s.id === societyId
        ? { ...s, subscription: { planId, status: "ACTIVE", stripeSubscriptionId: "simulation", trialEnd: null } }
        : s
    )
  );
}

/** Sociétés couvertes avant et plus après (simulation de rétrogradation ou de résiliation). */
export function societiesLosingCoverage(before: OwnerCoverage, after: OwnerCoverage): SocietyCoverageLine[] {
  return before.societies.filter((s) => s.covered && !after.coveredIds.has(s.societyId));
}

// ─── Lecture en base ────────────────────────────────────────────────────────

const SOCIETY_SELECT = {
  id: true,
  name: true,
  createdAt: true,
  ownerAttachedAt: true,
  // Rôle SUPER_ADMIN du titulaire du propriétaire lu dans la MÊME requête (relecture R14,
  // point 3) : sous verrou, aucune lecture ne passe par une autre connexion du pool.
  proprietaire: {
    select: {
      siret: true,
      userId: true,
      user: { select: { userSocieties: { where: { role: "SUPER_ADMIN" }, select: { id: true }, take: 1 } } },
    },
  },
  subscription: { select: { planId: true, status: true, stripeSubscriptionId: true, trialEnd: true, cancelAt: true, currentPeriodEnd: true } },
} as const;

type SocietyRow = {
  id: string;
  name: string;
  createdAt: Date;
  ownerAttachedAt?: Date | null;
  proprietaire: { siret: string | null; userId: string | null; user?: { userSocieties: { id: string }[] } | null } | null;
  subscription: CoverageSubscription | null;
};

export interface OwnerScope {
  /** Propriétaire (null : société sans propriétaire, seule dans son périmètre). */
  ownerId: string | null;
  /** Sociétés prises en compte (hors démonstration, hors sociétés exemptées). */
  societies: CoverageSociety[];
  /** Sociétés exemptées (groupe mandataire) du propriétaire : gratuites, hors quota. */
  exemptSocietyCount: number;
  coverage: OwnerCoverage;
}

function buildScope(ownerId: string | null, rows: SocietyRow[] | null | undefined): OwnerScope {
  const societies: CoverageSociety[] = [];
  let exemptSocietyCount = 0;
  for (const row of rows ?? []) {
    // Exemption (groupe mandataire) : SIRET du mandataire ET titulaire SUPER_ADMIN, lus
    // avec la société (même règle que `isUserSuperAdmin`).
    if (isMandataireSiret(row.proprietaire?.siret) && (row.proprietaire?.user?.userSocieties?.length ?? 0) > 0) {
      exemptSocietyCount++;
      continue;
    }
    societies.push({ id: row.id, name: row.name, createdAt: row.createdAt, ownerAttachedAt: row.ownerAttachedAt ?? null, subscription: row.subscription ?? null });
  }
  return { ownerId, societies, exemptSocietyCount, coverage: computeOwnerCoverage(societies) };
}

/**
 * Périmètre de couverture d'une société : les sociétés de son propriétaire. null pour une
 * démo ou une société inconnue. `db` : transaction qui tient le verrou du propriétaire.
 */
export async function loadOwnerScopeForSociety(societyId: string, db: CoverageDb = prisma): Promise<OwnerScope | null> {
  const society = await db.society.findUnique({
    where: { id: societyId },
    select: { id: true, ownerId: true, isDemo: true },
  });
  if (!society || society.isDemo) return null;
  const rows = (await db.society.findMany({
    where: society.ownerId ? { ownerId: society.ownerId, isDemo: false } : { id: society.id },
    select: SOCIETY_SELECT,
    orderBy: { createdAt: "asc" },
  })) as SocietyRow[] | undefined;
  return buildScope(society.ownerId ?? null, rows);
}

/** Client de lecture : `prisma`, ou la transaction qui tient le verrou du propriétaire. */
export type CoverageDb = Pick<Prisma.TransactionClient, "society">;

/** Périmètre d'un propriétaire (création de société ; `db` : relecture sous verrou). */
export async function loadOwnerScopeForUser(userId: string, db: CoverageDb = prisma): Promise<OwnerScope> {
  const rows = (await db.society.findMany({
    where: { ownerId: userId, isDemo: false },
    select: SOCIETY_SELECT,
    orderBy: { createdAt: "asc" },
  })) as SocietyRow[] | undefined;
  return buildScope(userId, rows);
}

/** Libellé « 3 sociétés » / « 1 société ». */
export function societyCountLabel(count: number): string {
  return `${count} société${count > 1 ? "s" : ""}`;
}
