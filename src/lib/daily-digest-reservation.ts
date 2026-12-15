import { prisma } from "@/lib/prisma";
import { startOfAccountingDay } from "@/lib/accounting-dates";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Un seul récapitulatif quotidien par utilisateur et par jour civil de Paris (A192, audit Codex
 * du 16/12/2026). Avant le correctif, `dailyDigestLastSentAt` n'entrait pas dans la sélection :
 * deux exécutions du cron le même jour envoyaient deux récapitulatifs.
 */

/** Utilisateur sans récapitulatif envoyé depuis minuit (heure de Paris). */
export function digestNotSentTodayWhere(now: Date): Prisma.UserWhereInput {
  return {
    OR: [{ dailyDigestLastSentAt: null }, { dailyDigestLastSentAt: { lt: startOfAccountingDay(now) } }],
  };
}

/**
 * Réserve l'envoi AVANT le courriel : mise à jour conditionnelle (dernier envoi antérieur au jour
 * civil de Paris). Seule l'exécution qui obtient `count === 1` envoie.
 */
export async function reserveDailyDigest(userId: string, now: Date): Promise<boolean> {
  const { count } = await prisma.user.updateMany({
    where: { id: userId, ...digestNotSentTodayWhere(now) },
    data: { dailyDigestLastSentAt: now },
  });
  return count === 1;
}

/**
 * Envoi en échec : remet l'ancienne date pour qu'une reprise le même jour soit possible. Ne touche
 * qu'à la réservation posée par cette exécution (`dailyDigestLastSentAt === now`).
 */
export async function releaseDailyDigest(userId: string, now: Date, previous: Date | null): Promise<void> {
  await prisma.user.updateMany({
    where: { id: userId, dailyDigestLastSentAt: now },
    data: { dailyDigestLastSentAt: previous },
  });
}
