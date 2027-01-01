"use server";

import { getOptionalSocietyActionContext, requireSocietyActionContext } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { assertUserMemberOfSociety } from "@/lib/society-ownership";
import { revalidatePath } from "next/cache";
import type { NotificationType } from "@/generated/prisma/client";
import { preferenceKeyForType } from "@/lib/notification-preferences";
import { filterRecipientsByPreference } from "@/lib/notification-preferences-server";

// ── Créer une notification (interne / depuis webhook) ──────
// This function requires authentication and verifies the caller
// has access to the target society before creating a notification.

export async function createNotification(input: {
  userId: string;
  societyId: string;
  type: NotificationType;
  title: string;
  message: string;
  link?: string;
}) {
  // Créer une notification pour un tiers est réservé aux gestionnaires.
  await requireSocietyActionContext(input.societyId, { minRole: "GESTIONNAIRE", module: "relances", permission: "write" });

  if (input.type === "WORK_ITEM_ASSIGNED") throw new Error("Avis réservé aux affectations");

  // Anti-IDOR : le destinataire doit être membre (ou propriétaire) de cette société.
  await assertUserMemberOfSociety(input.societyId, input.userId);

  // Préférences du destinataire (décision du 16/12/2026) : règle unique `shouldNotify`.
  const key = preferenceKeyForType(input.type);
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

// ── Récupérer les notifications de l'utilisateur ──────────

export async function getNotifications(societyId: string, limit = 20) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "dashboard", permission: "read" });
  if (!context) return null;

  return prisma.notification.findMany({
    where: { userId: context.userId, societyId },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}

// ── Nombre de notifications non lues ──────────────────────

export async function getUnreadCount(societyId: string): Promise<number> {
  const context = await getOptionalSocietyActionContext(societyId, { module: "dashboard", permission: "read" });
  if (!context) return 0;

  return prisma.notification.count({
    where: { userId: context.userId, societyId, isRead: false },
  });
}

// ── Marquer comme lu ───────────────────────────────────────

export async function markAsRead(
  societyId: string,
  notificationId: string
): Promise<void> {
  const context = await getOptionalSocietyActionContext(societyId, { module: "dashboard", permission: "read" });
  if (!context) return;

  await prisma.notification.updateMany({
    where: { id: notificationId, userId: context.userId, societyId },
    data: { isRead: true, readAt: new Date() },
  });

  revalidatePath("/notifications");
}

// ── Tout marquer comme lu ─────────────────────────────────

export async function markAllAsRead(societyId: string): Promise<void> {
  const context = await getOptionalSocietyActionContext(societyId, { module: "dashboard", permission: "read" });
  if (!context) return;

  await prisma.notification.updateMany({
    where: { userId: context.userId, societyId, isRead: false },
    data: { isRead: true, readAt: new Date() },
  });

  revalidatePath("/notifications");
}

// ── Supprimer une notification ─────────────────────────────

export async function deleteNotification(
  societyId: string,
  notificationId: string
): Promise<void> {
  const context = await getOptionalSocietyActionContext(societyId, { module: "dashboard", permission: "read" });
  if (!context) return;

  await prisma.notification.deleteMany({
    where: { type: { not: "WORK_ITEM_ASSIGNED" }, id: notificationId, userId: context.userId, societyId },
  });

  revalidatePath("/notifications");
}
