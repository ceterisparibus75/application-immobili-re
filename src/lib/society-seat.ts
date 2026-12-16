// Contrôle commun avant d'ajouter un membre à une société (dernier lot, 17/12/2026) :
// abonnement actif puis limite d'utilisateurs de l'offre. Partagé par le rattachement
// (`assignUserToSociety`), la création depuis l'administration (`createUser`) et
// l'invitation d'un contact (`inviteContactAsUser`) — même ordre, mêmes messages.
// Sans "use server" : simple fonction serveur importée par les actions.
import type { Prisma } from "@/generated/prisma/client";
import { checkSubscriptionActive, checkUserLimit, type UserSeatLimit } from "@/lib/plan-limits";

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
