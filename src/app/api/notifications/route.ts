import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { URGENT_NOTIFICATION_TYPES } from "@/lib/notification-urgency";

/**
 * Alertes urgentes NON LUES renvoyées à part, quelle que soit la limite de la liste (A499 ;
 * décision du 16/12/2026 : le filtre « Urgent » montre les 20 urgences non lues les plus récentes,
 * en cohérence avec le compteur).
 */
const URGENT_LIST_LIMIT = 20;

/** Compteurs renvoyés par la lecture et après chaque modification (réconciliation, A498). */
async function unreadCounts(userId: string, societyId: string) {
  const [unreadCount, urgentUnreadCount] = await Promise.all([
    prisma.notification.count({ where: { userId, societyId, isRead: false } }),
    prisma.notification.count({
      where: { userId, societyId, isRead: false, type: { in: URGENT_NOTIFICATION_TYPES } },
    }),
  ]);
  return { unreadCount, urgentUnreadCount };
}

export async function GET(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext({ access: { module: "dashboard", permission: "read" } });
  if (context instanceof NextResponse) return context;

  const { societyId, userId } = context;

  const url = new URL(req.url);
  const parsedLimit = parseInt(url.searchParams.get("limit") ?? "20");
  const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 20;
  const unreadOnly = url.searchParams.get("unread") === "true";
  // Même ordre que le flux temps réel et la fusion côté client : date puis identifiant.
  const orderBy = [{ createdAt: "desc" as const }, { id: "desc" as const }];

  const [notifications, urgent, counts] = await Promise.all([
    prisma.notification.findMany({
      where: {
        userId,
        societyId,
        ...(unreadOnly ? { isRead: false } : {}),
      },
      orderBy,
      take: limit,
    }),
    // Alertes urgentes non lues (règle `notification-urgency.ts`) lues à part : le filtre
    // « Urgent » de la cloche ne dépend plus de la position de l'alerte dans la liste (A499).
    prisma.notification.findMany({
      where: {
        userId,
        societyId,
        type: { in: URGENT_NOTIFICATION_TYPES },
        isRead: false,
      },
      orderBy,
      take: URGENT_LIST_LIMIT,
    }),
    unreadCounts(userId, societyId),
  ]);

  return NextResponse.json({ data: notifications, urgent, meta: counts });
}

export async function PATCH(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext({ access: { module: "dashboard", permission: "read" } });
  if (context instanceof NextResponse) return context;

  const { societyId, userId } = context;

  const { action, ids } = await req.json() as { action: "mark_read" | "mark_all_read"; ids?: string[] };

  if (action === "mark_all_read") {
    await prisma.notification.updateMany({
      where: { userId, societyId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
  } else if (action === "mark_read" && ids?.length) {
    await prisma.notification.updateMany({
      where: { id: { in: ids }, userId, societyId },
      data: { isRead: true, readAt: new Date() },
    });
  }

  // Compteurs relus après l'écriture : le client se réconcilie sur le serveur (A498).
  return NextResponse.json({ ok: true, meta: await unreadCounts(userId, societyId) });
}
