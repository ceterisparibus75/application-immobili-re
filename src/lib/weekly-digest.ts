import { prisma } from "@/lib/prisma";
import { getParisDateParts } from "@/lib/paris-date";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Résumé hebdomadaire (décision du 16/12/2026, audit A497) : même contenu que le résumé
 * quotidien (`buildDailyDigestForUser(…, { frequency: "weekly" })`), envoyé le lundi aux
 * utilisateurs qui l'ont choisi (`User.weeklyDigestEnabled`).
 *
 * Un seul envoi par utilisateur et par semaine ISO du calendrier de Paris :
 * - clé de semaine `2026-W51` (`parisIsoWeekKey`) ;
 * - réservation conditionnelle AVANT le courriel (`reserveWeeklyDigest` : `updateMany` sur
 *   `weeklyDigestWeek` ≠ clé, `count === 1`) — deux passages simultanés : un seul envoie ;
 * - preuve d'envoi (`EmailDeliveryProof`, `entityType` = `WeeklyDigest`, `entityId` =
 *   `<utilisateur>:<semaine>`) : un envoi déjà accepté cette semaine n'est jamais refait, même
 *   si la réservation a été rendue ou effacée entre-temps ;
 * - envoi refusé → `releaseWeeklyDigest` remet la semaine et la date précédentes (reprise
 *   possible dans la semaine).
 */

export const WEEKLY_DIGEST_PROOF_ENTITY = "WeeklyDigest";

/** Statuts d'une preuve d'envoi acceptée par la messagerie (comme `bank-consent-expiration`). */
const ACCEPTED_PROOF_STATUSES = ["SENT", "DELIVERED", "BOUNCED", "COMPLAINED", "DELIVERY_DELAYED"] as const;

/** Semaine ISO 8601 du calendrier de Paris : `2026-W51` (le jeudi de la semaine donne l'année). */
export function parisIsoWeekKey(now: Date): string {
  const { year, month, day } = getParisDateParts(now);
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const isoYear = date.getUTCFullYear();
  const week = Math.ceil(((date.getTime() - Date.UTC(isoYear, 0, 1)) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

export function weeklyDigestProofEntityId(userId: string, weekKey: string): string {
  return `${userId}:${weekKey}`;
}

/** Utilisateur sans résumé hebdomadaire réservé pour cette semaine. */
export function weeklyDigestNotSentWhere(weekKey: string): Prisma.UserWhereInput {
  return { OR: [{ weeklyDigestWeek: null }, { weeklyDigestWeek: { not: weekKey } }] };
}

/** Utilisateurs à servir cette semaine (gestionnaires d'au moins une société active, hors démo). */
export async function getEligibleUserIdsForWeeklyDigest(weekKey: string): Promise<string[]> {
  const users = await prisma.user.findMany({
    where: {
      isActive: true,
      weeklyDigestEnabled: true,
      ...weeklyDigestNotSentWhere(weekKey),
      userSocieties: {
        some: {
          role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] },
          society: { isActive: true, isDemo: false },
        },
      },
    },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

/** Vrai si un résumé de cette semaine a déjà été accepté par la messagerie (preuve d'envoi). */
export async function weeklyDigestAlreadyProven(userId: string, weekKey: string): Promise<boolean> {
  const proof = await prisma.emailDeliveryProof.findFirst({
    where: {
      entityType: WEEKLY_DIGEST_PROOF_ENTITY,
      entityId: weeklyDigestProofEntityId(userId, weekKey),
      status: { in: [...ACCEPTED_PROOF_STATUSES] },
    },
    select: { id: true },
  });
  return Boolean(proof);
}

/** Réserve l'envoi de la semaine AVANT le courriel ; seule l'exécution qui obtient `true` envoie. */
export async function reserveWeeklyDigest(userId: string, weekKey: string, now: Date): Promise<boolean> {
  const { count } = await prisma.user.updateMany({
    where: { id: userId, weeklyDigestEnabled: true, ...weeklyDigestNotSentWhere(weekKey) },
    data: { weeklyDigestWeek: weekKey, weeklyDigestLastSentAt: now },
  });
  return count === 1;
}

/** Envoi refusé : remet la semaine et la date précédentes (seulement la réservation de cette exécution). */
export async function releaseWeeklyDigest(
  userId: string,
  weekKey: string,
  now: Date,
  previous: { week: string | null; sentAt: Date | null },
): Promise<void> {
  await prisma.user.updateMany({
    where: { id: userId, weeklyDigestWeek: weekKey, weeklyDigestLastSentAt: now },
    data: { weeklyDigestWeek: previous.week, weeklyDigestLastSentAt: previous.sentAt },
  });
}
