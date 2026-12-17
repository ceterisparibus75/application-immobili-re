// Contrôle commun avant d'ajouter un membre à une société (dernier lot, 17/12/2026) :
// abonnement actif puis limite d'utilisateurs de l'offre. Partagé par le rattachement
// (`assignUserToSociety`), la création depuis l'administration (`createUser`) et
// l'invitation d'un contact (`inviteContactAsUser`, compte actif ou nouveau) — même ordre,
// mêmes messages. Depuis le 18/12/2026, CHAQUE ajout est aussi recompté sous le verrou
// `user-limit:<société>` dans la transaction qui écrit le rattachement
// (`reserveSeatUnderLock`) : deux ajouts simultanés ne dépassent plus le plafond.
// Sans "use server" : simples fonctions serveur importées par les actions.
import type { Prisma } from "@/generated/prisma/client";
import { checkSubscriptionActive, checkUserLimit, type UserSeatLimit } from "@/lib/plan-limits";
import { assertNoBillingChangeForSociety, BillingChangeInProgressError } from "@/lib/society-subscription";

/** Motif du refus, ou `null` si une place peut être occupée dans la société. */
export async function newMemberRefusal(societyId: string): Promise<string | null> {
  const subscription = await checkSubscriptionActive(societyId);
  if (!subscription.active) return subscription.message ?? "L'abonnement de la société n'est pas actif.";
  const users = await checkUserLimit(societyId);
  if (!users.allowed) return users.message ?? "Limite d'utilisateurs de l'offre atteinte.";
  return null;
}

/**
 * Verrou consultatif `user-limit:<société>` (audit Codex du 16/12/2026, A232), pris DANS la
 * transaction qui ajoute le membre : les ajouts simultanés sont sérialisés et le plafond est
 * recompté sous ce verrou (`seatLimitRefusalUnderLock`), après le contrôle `newMemberRefusal`.
 */
export async function lockSocietySeats(
  tx: Pick<Prisma.TransactionClient, "$executeRaw">,
  societyId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`user-limit:${societyId}`}))`;
}

/**
 * Motif du refus si la société a atteint son plafond, recompté dans la transaction (à appeler
 * sous `lockSocietySeats`). `seatLimit` vient de `getUserSeatLimit`, lu hors transaction.
 */
export async function seatLimitRefusalUnderLock(
  tx: Pick<Prisma.TransactionClient, "userSociety">,
  societyId: string,
  seatLimit: UserSeatLimit,
): Promise<string | null> {
  if (!seatLimit.limited) return null;
  if (seatLimit.maxUsers <= 0) return seatLimit.message;
  const count = await tx.userSociety.count({ where: { societyId } });
  return count >= seatLimit.maxUsers ? seatLimit.message : null;
}

/** Plafond atteint, constaté sous le verrou : lever dans la transaction, traduire en refus. */
export class SeatLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeatLimitError";
  }
}

/**
 * À appeler en tête de la transaction qui crée le rattachement `userId` ↔ `societyId`
 * (18/12/2026) : prend le verrou `user-limit:<société>`, relit le rattachement SOUS le
 * verrou et, s'il n'existe pas (nouvelle place), recompte le plafond
 * (`seatLimitRefusalUnderLock`) — lève `SeatLimitError` s'il est atteint. Un membre déjà
 * rattaché (changement de rôle, renvoi d'invitation) n'est jamais compté (A234).
 * `userId` nul = compte pas encore créé, donc nouvelle place.
 */
export async function reserveSeatUnderLock(
  tx: Pick<Prisma.TransactionClient, "$executeRaw" | "userSociety" | "society" | "verificationToken">,
  params: { societyId: string; userId: string | null; seatLimit: UserSeatLimit },
): Promise<{ alreadyMember: boolean }> {
  const { societyId, userId, seatLimit } = params;
  await lockSocietySeats(tx, societyId);
  const member = userId
    ? await tx.userSociety.findUnique({
        where: { userId_societyId: { userId, societyId } },
        select: { id: true },
      })
    : null;
  if (member) return { alreadyMember: true };
  // Changement d'abonnement en cours (relecture R14, point 7) : refus immédiat, sous le
  // verrou `user-limit:` déjà pris (même message que la création de société).
  try {
    await assertNoBillingChangeForSociety(tx, societyId);
  } catch (error) {
    if (error instanceof BillingChangeInProgressError) throw new SeatLimitError(error.message);
    throw error;
  }
  const refusal = await seatLimitRefusalUnderLock(tx, societyId, seatLimit);
  if (refusal) throw new SeatLimitError(refusal);
  return { alreadyMember: false };
}
