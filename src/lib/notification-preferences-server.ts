import { prisma } from "@/lib/prisma";
import {
  isMandatoryPreference,
  shouldNotify,
  type NotificationChannel,
  type NotificationPreferenceKey,
} from "@/lib/notification-preferences";

/**
 * Filtre une liste de destinataires selon leurs préférences (règle `shouldNotify`, décision du
 * 16/12/2026). Alerte obligatoire → liste inchangée, sans lecture en base. Sinon une seule
 * lecture des préférences ; un utilisateur introuvable garde la valeur par défaut (activé).
 * Ordre et doublons de `userIds` conservés.
 */
export async function filterRecipientsByPreference(
  userIds: string[],
  key: NotificationPreferenceKey,
  channel: NotificationChannel,
  db: Pick<typeof prisma, "user"> = prisma,
): Promise<string[]> {
  if (userIds.length === 0 || isMandatoryPreference(key)) return userIds;
  const users = await db.user.findMany({
    where: { id: { in: [...new Set(userIds)] } },
    select: { id: true, notificationPreferences: true },
  });
  const refused = new Set(
    (users ?? []).filter((u) => !shouldNotify(u.notificationPreferences, key, channel)).map((u) => u.id),
  );
  return userIds.filter((id) => !refused.has(id));
}

/** Un seul destinataire : vrai si la notification doit partir par ce canal. */
export async function userAcceptsNotification(
  userId: string,
  key: NotificationPreferenceKey,
  channel: NotificationChannel,
  db: Pick<typeof prisma, "user"> = prisma,
): Promise<boolean> {
  return (await filterRecipientsByPreference([userId], key, channel, db)).length === 1;
}
