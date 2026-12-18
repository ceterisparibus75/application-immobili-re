/**
 * Fiche d'abonnement d'une nouvelle société et verrou de facturation du propriétaire
 * (modèle « un abonnement par propriétaire », 16/12/2026). Module sans "use server" :
 * partagé par `createSociety`, `createPersonalSociety`, `claimSociety`, l'ouverture d'un
 * abonnement et le changement de formule.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import type { SocietyLimitCheck } from "@/lib/plan-limits";
import type { CoverageDb } from "@/lib/subscription-coverage";
import type { TrialPlan } from "@/lib/trial-plan";

/** Quota de sociétés atteint au recomptage sous verrou (création simultanée, changement de formule). */
export class SocietyQuotaReachedError extends Error {
  constructor(message?: string) {
    super(message ?? "Le nombre de sociétés couvertes par votre formule vient d'être atteint. Passez à la formule supérieure depuis Compte › Abonnement pour créer une nouvelle société.");
    this.name = "SocietyQuotaReachedError";
  }
}

/**
 * Clé du verrou de facturation d'un propriétaire (relecture R12, point 5) : création ou
 * rattachement de société, ouverture d'un abonnement et changement de formule prennent
 * le MÊME verrou, ils ne peuvent donc pas se croiser (ex. : création d'une 4e société
 * pendant le passage de Pro à Starter).
 */
export function ownerBillingLockKey(ownerId: string): string {
  return `owner-billing:${ownerId}`;
}

/**
 * Geste au-delà de la formule de l'état final pendant une période de coexistence, sans
 * l'accord de l'utilisateur (décision « Additionner, prévenir » du 17/12/2026) : l'action
 * renvoie `confirmationRequired` et l'écran redemande avec `acceptEndOfPeriodWarning`.
 */
export class EndOfPeriodConfirmationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EndOfPeriodConfirmationError";
  }
}

/** Changement d'abonnement en cours (réservation active) ou verrou non obtenu à temps. */
export const BILLING_CHANGE_IN_PROGRESS = "Un changement d'abonnement est en cours, réessayez dans un instant.";

export class BillingChangeInProgressError extends Error {
  constructor() {
    super(BILLING_CHANGE_IN_PROGRESS);
    this.name = "BillingChangeInProgressError";
  }
}

/** Attente maximale du verrou du propriétaire (relecture R13) : au-delà, refus clair plutôt qu'une connexion immobilisée. */
const OWNER_LOCK_TIMEOUT = "5s";

function isLockTimeout(error: unknown): boolean {
  const e = error as { message?: unknown; code?: unknown; meta?: unknown; cause?: unknown };
  let text = `${String(error)} ${String(e?.code ?? "")}`;
  try {
    text += JSON.stringify(e?.meta ?? null) + JSON.stringify(e?.cause ?? null);
  } catch {
    // structure circulaire : le message suffit
  }
  return text.includes("55P03") || /lock timeout/i.test(text);
}

/**
 * Verrou consultatif du propriétaire, tenu jusqu'à la fin de la transaction `tx`, avec
 * `SET LOCAL lock_timeout` : si un autre traitement du même propriétaire le garde plus de
 * 5 s, `BillingChangeInProgressError`. Les transactions qui le prennent sont courtes :
 * aucun appel Stripe n'est fait sous ce verrou (relecture R13, point 1).
 */
export async function lockOwnerBilling(
  tx: Pick<Prisma.TransactionClient, "$executeRaw" | "$executeRawUnsafe">,
  ownerId: string
): Promise<void> {
  try {
    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${OWNER_LOCK_TIMEOUT}'`);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ownerBillingLockKey(ownerId)}))`;
  } catch (error) {
    if (isLockTimeout(error)) throw new BillingChangeInProgressError();
    throw error;
  }
}

/**
 * Fiche d'abonnement d'une société prise `FOR NO KEY UPDATE` (rattachement, relecture
 * R15 M1), sous le `lock_timeout` posé par `lockOwnerBilling` : une attente de plus de
 * 5 s (webhook en cours sur cette fiche) donne `BillingChangeInProgressError` (message
 * clair) au lieu de l'erreur brute 55P03 (relecture R17).
 */
export async function lockSocietySubscriptionRow(
  tx: Pick<Prisma.TransactionClient, "$executeRaw">,
  societyId: string
): Promise<void> {
  try {
    await tx.$executeRaw`SELECT 1 FROM "Subscription" WHERE "societyId" = ${societyId} FOR NO KEY UPDATE`;
  } catch (error) {
    if (isLockTimeout(error)) throw new BillingChangeInProgressError();
    throw error;
  }
}

// ─── Réservation « changement d'abonnement en cours » ────────────────────────
//
// Un appel Stripe (changement de formule, ouverture d'un paiement) peut durer plusieurs
// secondes : il ne se fait plus dans une transaction ouverte (épuisement du pool de
// connexions, relecture R13). À la place, une réservation courte et durable est posée
// sous le verrou du propriétaire, puis retirée après l'appel. La création et le
// rattachement de société, l'ajout de lots ou d'utilisateurs, un second changement ou une
// seconde souscription la vérifient sous le même verrou et refusent tout de suite avec
// « Un changement d'abonnement est en cours… ».
// Support sans migration : la table `VerificationToken` (inutilisée par l'application,
// aucune authentification par lien), identifiant `mygestia:owner-billing-change`.
//
// Relecture R14 (point 1) : chaque réservation porte une valeur unique
// (`owner-billing-change:<propriétaire>#<aléa>`) et n'est retirée que si cette valeur est
// encore la sienne : un traitement dont la réservation a expiré ne retire jamais celle du
// traitement suivant. Elle est recherchée par l'identifiant ET le préfixe du propriétaire.

const RESERVATION_IDENTIFIER = "mygestia:owner-billing-change";

/**
 * Durée de vie d'une réservation : 6 minutes. Elle dépasse la durée maximale d'un
 * traitement qui la tient : client Stripe borné à 20 s par essai et 1 nouvel essai
 * (`src/lib/stripe.ts`), soit environ 41 s par appel et 2 minutes pour les 3 appels d'un
 * changement de formule ; et surtout la durée maximale d'une action serveur sur Vercel
 * (300 s par défaut, la page Compte › Abonnement ne la modifie pas), au-delà de laquelle
 * le traitement est interrompu. Contrepartie : après une interruption, ou quand Stripe a
 * changé sans que la base suive, le propriétaire attend au plus 6 minutes (ou le webhook).
 */
export const RESERVATION_TTL_MS = 6 * 60 * 1000;

/**
 * Suffixe d'une réservation laissée à retirer par le webhook (Stripe modifié, base pas
 * encore à jour), suivi de la société dont l'abonnement a changé (relecture R15, M5) :
 * le webhook ne retire que les réservations de la société qu'il vient d'écrire.
 */
function awaitingWebhookSuffix(societyId: string): string {
  return `#attente-webhook:${societyId}`;
}

function reservationPrefix(ownerKey: string): string {
  return `owner-billing-change:${ownerKey}#`;
}

/** Réservation posée par un traitement : à rendre à `releaseBillingChange`. */
export type BillingReservation = { ownerKey: string; token: string };

type ReservationDb = Pick<Prisma.TransactionClient, "verificationToken">;

/** Refuse (`BillingChangeInProgressError`) si un changement d'abonnement du propriétaire est en cours. */
export async function assertNoBillingChangeInProgress(db: ReservationDb, ownerKey: string): Promise<void> {
  const row = await db.verificationToken.findFirst({
    where: {
      identifier: RESERVATION_IDENTIFIER,
      token: { startsWith: reservationPrefix(ownerKey) },
      expires: { gt: new Date() },
    },
  });
  if (row) throw new BillingChangeInProgressError();
}

/** Pose la réservation (à appeler sous le verrou du propriétaire, après les contrôles). */
export async function reserveBillingChange(db: ReservationDb, ownerKey: string): Promise<BillingReservation> {
  await assertNoBillingChangeInProgress(db, ownerKey);
  const prefix = reservationPrefix(ownerKey);
  // Réservations expirées du même propriétaire (traitements interrompus) : nettoyées.
  await db.verificationToken.deleteMany({ where: { identifier: RESERVATION_IDENTIFIER, token: { startsWith: prefix } } });
  const token = `${prefix}${randomUUID()}`;
  await db.verificationToken.create({
    data: { identifier: RESERVATION_IDENTIFIER, token, expires: new Date(Date.now() + RESERVATION_TTL_MS) },
  });
  return { ownerKey, token };
}

/**
 * Retire la réservation SI elle est encore la sienne (après l'appel Stripe, succès ou
 * échec sans modification chez Stripe). Jamais bloquant.
 */
export async function releaseBillingChange(db: ReservationDb, reservation: BillingReservation): Promise<void> {
  try {
    await db.verificationToken.deleteMany({ where: { identifier: RESERVATION_IDENTIFIER, token: reservation.token } });
  } catch (error) {
    console.error("[abonnement] réservation non retirée (elle expirera seule)", error);
  }
}

/**
 * Stripe a été modifié mais la base n'a pas pu suivre (relecture R14, point 2) : la
 * réservation n'est PAS retirée ; elle est marquée pour que le webhook la retire après
 * avoir écrit le nouvel état, sinon elle expire seule. Jamais bloquant.
 */
export async function leaveBillingChangeToWebhook(db: ReservationDb, reservation: BillingReservation, societyId: string): Promise<void> {
  try {
    await db.verificationToken.updateMany({
      where: { identifier: RESERVATION_IDENTIFIER, token: reservation.token },
      data: { token: `${reservation.token}${awaitingWebhookSuffix(societyId)}` },
    });
  } catch (error) {
    console.error("[abonnement] réservation non marquée (elle expirera seule)", error);
  }
}

/**
 * Webhook : l'état Stripe de `societyId` vient d'être écrit en base ; les réservations
 * laissées en attente du webhook pour CETTE société sont retirées (relecture R15, M5). Une réservation d'un changement
 * EN COURS (non marquée) n'est jamais touchée. Jamais bloquant.
 */
export async function releaseBillingChangesAwaitingWebhook(db: ReservationDb, ownerKey: string, societyId: string): Promise<void> {
  try {
    await db.verificationToken.deleteMany({
      where: {
        identifier: RESERVATION_IDENTIFIER,
        token: { startsWith: reservationPrefix(ownerKey), endsWith: awaitingWebhookSuffix(societyId) },
      },
    });
  } catch (error) {
    console.error("[abonnement] réservation en attente du webhook non retirée (elle expirera seule)", error);
  }
}

/** Clé de facturation d'une société : son propriétaire, sinon la société seule. */
export function billingOwnerKey(societyId: string, ownerId: string | null | undefined): string {
  return ownerId ?? `societe:${societyId}`;
}

/**
 * Ajout de lots ou d'utilisateurs (relecture R14, point 7) : refuse
 * (`BillingChangeInProgressError`) si un changement d'abonnement du propriétaire de la
 * société est en cours. Appelé sous le verrou EXISTANT de l'ajout (`lot-limit:` ou
 * `user-limit:<société>`), sans prendre le verrou du propriétaire : l'ordre des verrous
 * ne change pas. Limite connue (CLAUDE.md) : un ajout dont la transaction croise, à la
 * milliseconde, celle qui pose la réservation n'est pas vu par le calcul des conséquences.
 */
export async function assertNoBillingChangeForSociety(
  db: Pick<Prisma.TransactionClient, "society" | "verificationToken">,
  societyId: string
): Promise<void> {
  const society = await db.society.findUnique({ where: { id: societyId }, select: { ownerId: true } });
  await assertNoBillingChangeInProgress(db, billingOwnerKey(societyId, society?.ownerId));
}

/**
 * Place pour une nouvelle société de `userId`, réservée dans la transaction `tx` (fonction
 * commune à `createSociety` et `createPersonalSociety`, relecture R12 point 2) : prend le
 * verrou du propriétaire, refuse si un changement d'abonnement est en cours, puis refait
 * le contrôle du quota (`check`, en pratique `checkSocietyLimit`) AVEC `tx`, donc après
 * toute création, tout rattachement ou tout changement de formule concurrent validé.
 * Lève `SocietyQuotaReachedError` si la place n'existe plus. Le résultat relu décide de
 * la fiche d'abonnement (couverte ou essai).
 */
export async function reserveOwnedSocietySlot(
  tx: Pick<Prisma.TransactionClient, "$executeRaw" | "$executeRawUnsafe" | "society" | "verificationToken">,
  userId: string,
  check: (userId: string, db: CoverageDb) => Promise<SocietyLimitCheck>
): Promise<SocietyLimitCheck> {
  await lockOwnerBilling(tx, userId);
  await assertNoBillingChangeInProgress(tx, userId);
  const fresh = await check(userId, tx);
  if (!fresh?.allowed) throw new SocietyQuotaReachedError(fresh?.message);
  return fresh;
}

/**
 * Société exemptée de facturation (groupe mandataire, décision « Laisser passer » du
 * 16/12/2026) : hors quota, mais le verrou et la réservation du propriétaire sont
 * respectés comme pour toute création. Fiche sans essai (l'exemption donne l'accès).
 */
export async function reserveExemptSocietySlot(
  tx: Pick<Prisma.TransactionClient, "$executeRaw" | "$executeRawUnsafe" | "verificationToken">,
  userId: string
): Promise<SocietyLimitCheck> {
  await lockOwnerBilling(tx, userId);
  await assertNoBillingChangeInProgress(tx, userId);
  return { allowed: true, coveredBySubscription: true };
}

/**
 * - Société couverte tout de suite par l'abonnement du propriétaire : aucun essai
 *   (statut CANCELED, essai marqué consommé) — l'accès vient de la couverture
 *   (`computeOwnerCoverage`). Ainsi un paiement en échec coupe aussi cette société :
 *   aucun essai propre ne la maintient ouverte.
 * - Sinon (première société sans abonnement) : essai implicite de 14 jours, sur le
 *   plan choisi à l'inscription (`trialPlan`, Starter par défaut).
 */
export function newSocietySubscriptionData(
  societyId: string,
  coveredBySubscription: boolean,
  trialEnd: Date,
  trialPlan: TrialPlan = "STARTER",
) {
  if (coveredBySubscription) {
    return { societyId, planId: "STARTER" as const, status: "CANCELED" as const, trialUsed: true };
  }
  return {
    societyId,
    // Plan choisi à l'inscription (User.trialPlan, décision du 17/12/2026), Starter sinon.
    planId: trialPlan,
    status: "TRIALING" as const,
    trialStart: new Date(),
    trialEnd,
    trialUsed: true, // Marquer immédiatement pour bloquer un 2ème trial
  };
}
