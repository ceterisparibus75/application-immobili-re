/**
 * Fiche d'abonnement d'une nouvelle société et verrou de facturation du propriétaire
 * (modèle « un abonnement par propriétaire », 16/12/2026). Module sans "use server" :
 * partagé par `createSociety`, `createPersonalSociety`, `claimSociety`, l'ouverture d'un
 * abonnement et le changement de formule.
 */
import type { Prisma } from "@/generated/prisma/client";
import type { SocietyLimitCheck } from "@/lib/plan-limits";
import type { CoverageDb } from "@/lib/subscription-coverage";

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

// ─── Réservation « changement d'abonnement en cours » ────────────────────────
//
// Un appel Stripe (changement de formule, ouverture d'un paiement) peut durer plusieurs
// secondes : il ne se fait plus dans une transaction ouverte (épuisement du pool de
// connexions, relecture R13). À la place, une réservation courte et durable est posée
// sous le verrou du propriétaire, puis retirée après l'appel ; elle expire seule au bout
// de 2 minutes si le traitement est interrompu. La création et le rattachement de
// société, un second changement ou une seconde souscription la vérifient sous le même
// verrou et refusent avec « Un changement d'abonnement est en cours… ».
// Support sans migration : la table `VerificationToken` (inutilisée par l'application,
// aucune authentification par lien) — identifiant `mygestia:owner-billing-change`.

const RESERVATION_IDENTIFIER = "mygestia:owner-billing-change";
const RESERVATION_TTL_MS = 2 * 60 * 1000;

function reservationToken(ownerKey: string): string {
  return `owner-billing-change:${ownerKey}`;
}

type ReservationDb = Pick<Prisma.TransactionClient, "verificationToken">;

/** Refuse (`BillingChangeInProgressError`) si un changement d'abonnement du propriétaire est en cours. */
export async function assertNoBillingChangeInProgress(db: ReservationDb, ownerKey: string): Promise<void> {
  const row = await db.verificationToken.findUnique({ where: { token: reservationToken(ownerKey) } });
  if (row?.expires && row.expires.getTime() > Date.now()) throw new BillingChangeInProgressError();
}

/** Pose la réservation (à appeler sous le verrou du propriétaire, après les contrôles). */
export async function reserveBillingChange(db: ReservationDb, ownerKey: string): Promise<void> {
  await assertNoBillingChangeInProgress(db, ownerKey);
  const token = reservationToken(ownerKey);
  await db.verificationToken.deleteMany({ where: { token } });
  await db.verificationToken.create({
    data: { identifier: RESERVATION_IDENTIFIER, token, expires: new Date(Date.now() + RESERVATION_TTL_MS) },
  });
}

/** Retire la réservation (après l'appel Stripe, succès ou échec). Jamais bloquant. */
export async function releaseBillingChange(db: ReservationDb, ownerKey: string): Promise<void> {
  try {
    await db.verificationToken.deleteMany({ where: { token: reservationToken(ownerKey) } });
  } catch (error) {
    console.error("[abonnement] réservation non retirée (elle expirera seule)", error);
  }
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
 * - Sinon (première société sans abonnement) : essai implicite de 14 jours.
 */
export function newSocietySubscriptionData(societyId: string, coveredBySubscription: boolean, trialEnd: Date) {
  if (coveredBySubscription) {
    return { societyId, planId: "STARTER" as const, status: "CANCELED" as const, trialUsed: true };
  }
  return {
    societyId,
    planId: "STARTER" as const,
    status: "TRIALING" as const,
    trialStart: new Date(),
    trialEnd,
    trialUsed: true, // Marquer immédiatement pour bloquer un 2ème trial
  };
}
