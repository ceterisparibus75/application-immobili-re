import { prisma } from "@/lib/prisma";
import type { NotificationType } from "@/generated/prisma/client";
import { preferenceKeyForType, type NotificationPreferenceKey } from "@/lib/notification-preferences";
import { filterRecipientsByPreference } from "@/lib/notification-preferences-server";

/**
 * Internal-only notification creation for server-side use by cron jobs, webhooks, etc.
 * This module is NOT a Server Action file — it cannot be called from the client.
 *
 * Préférences (décision du 16/12/2026) : la notification n'est créée que si le destinataire
 * ne l'a pas refusée (`shouldNotify`, canal « application ») ; sinon `null`. Clé de préférence
 * = `preferenceKey`, à défaut celle du type (`preferenceKeyForType`).
 */
export async function createInternalNotification(input: {
  userId: string;
  societyId: string;
  type: NotificationType;
  title: string;
  message: string;
  link?: string;
  preferenceKey?: NotificationPreferenceKey;
}) {
  const key = input.preferenceKey ?? preferenceKeyForType(input.type);
  if (key && (await filterRecipientsByPreference([input.userId], key, "inApp")).length === 0) return null;
  return prisma.notification.create({
    data: {
      userId: input.userId,
      societyId: input.societyId,
      type: input.type,
      title: input.title,
      message: input.message,
      link: input.link,
    },
  });
}

type DedupedNotificationKey = {
  societyId: string;
  type: NotificationType;
  /** Lien affiché de la notification ; clé de déduplication à défaut de `dedupeLink`. */
  link: string;
  /**
   * Clé de déduplication propre à l'objet alerté (ex. `/baux/<id>`), quand le lien
   * affiché peut varier pour un même objet (relecture R14, 17/12/2026 : l'alerte
   * d'échéance d'un bail mène à la case « Logement meublé » tant qu'elle manque).
   * Défaut : `link`.
   */
  dedupeLink?: string;
  /** Autres liens déjà employés pour le même objet, comptés comme envois antérieurs. */
  dedupeAlsoLinks?: string[];
  /** Début de la fenêtre : une notification créée avant ne compte pas (nouvelle échéance). */
  since: Date;
  /**
   * Filtre optionnel d'occurrence (décision du 17/12/2026, alertes d'échéance des baux) :
   * une notification antérieure ne compte que si elle concerne la même occurrence —
   * lien parmi `links` (forme qui porte l'occurrence), ou lien parmi les clés
   * (`dedupeLink`, `dedupeAlsoLinks` : notifications antérieures sans occurrence dans
   * le lien) ET message contenant `legacyMessageContains`. Absent : toute
   * notification des clés compte (comportement des autres appelants).
   */
  occurrence?: { links: string[]; legacyMessageContains: string };
};

function dedupeKeyOf(key: DedupedNotificationKey): string {
  return key.dedupeLink ?? key.link;
}

function dedupeLinksOf(key: DedupedNotificationKey): string[] {
  return [...new Set([dedupeKeyOf(key), ...(key.dedupeAlsoLinks ?? [])])];
}

/**
 * Destinataires qui ont déjà reçu la notification de cet objet depuis `since`
 * (A174, 17/12/2026) : la déduplication se fait par destinataire, jamais par
 * « une notification existe pour cet objet ».
 */
export async function alreadyNotifiedUserIds(
  key: DedupedNotificationKey & { userIds: string[] },
  db: Pick<typeof prisma, "notification"> = prisma,
): Promise<Set<string>> {
  if (key.userIds.length === 0) return new Set();
  const links = dedupeLinksOf(key);
  const linkFilter = key.occurrence
    ? {
        OR: [
          { link: { in: key.occurrence.links } },
          { link: { in: links }, message: { contains: key.occurrence.legacyMessageContains } },
        ],
      }
    : { link: { in: links } };
  const rows = await db.notification.findMany({
    where: {
      societyId: key.societyId,
      type: key.type,
      ...linkFilter,
      userId: { in: key.userIds },
      createdAt: { gte: key.since },
    },
    select: { userId: true },
  });
  return new Set(rows.map((row) => row.userId));
}

/**
 * Notification d'un objet à chaque destinataire, une seule fois par fenêtre
 * (A173, A174, 17/12/2026). Règle unique des crons qui notifient les membres
 * d'une société :
 * - clé = `dedupeLink` (à défaut `link`) propre à l'objet (un diagnostic, un bail),
 *   jamais l'immeuble seul ; `dedupeAlsoLinks` couvre les autres formes déjà envoyées ;
 * - `occurrence` (facultatif, cron des baux) : seule compte une notification de la
 *   même occurrence (même échéance annoncée) ;
 * - seuls les destinataires sans notification depuis `since` en reçoivent une : un
 *   passage interrompu est complété au suivant, sans doublon ;
 * - lecture et écriture dans une transaction sous verrou consultatif
 *   (`pg_advisory_xact_lock` sur type + clé) : deux passages simultanés ne
 *   doublonnent pas ; l'écriture est un seul `createMany`.
 * Retourne le nombre de notifications créées.
 */
export async function notifyRecipientsOnce(
  input: DedupedNotificationKey & {
    userIds: string[];
    title: string;
    message: string;
    /** Clé de préférence ; à défaut celle du type (décision du 16/12/2026). */
    preferenceKey?: NotificationPreferenceKey;
  },
): Promise<number> {
  const key = input.preferenceKey ?? preferenceKeyForType(input.type);
  // Destinataires qui ont refusé ce type dans l'application : écartés avant la transaction.
  const userIds = key
    ? await filterRecipientsByPreference([...new Set(input.userIds)], key, "inApp")
    : [...new Set(input.userIds)];
  if (userIds.length === 0) return 0;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`notification:${input.type}:${dedupeKeyOf(input)}`}))`;
    const done = await alreadyNotifiedUserIds({ ...input, userIds }, tx);
    const missing = userIds.filter((userId) => !done.has(userId));
    if (missing.length === 0) return 0;
    const { count } = await tx.notification.createMany({
      data: missing.map((userId) => ({
        userId,
        societyId: input.societyId,
        type: input.type,
        title: input.title,
        message: input.message,
        link: input.link,
      })),
    });
    return count;
  });
}
