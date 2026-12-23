import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { URGENT_NOTIFICATION_TYPES } from "@/lib/notification-urgency";
import {
  afterStreamCursor,
  decodeStreamCursor,
  encodeStreamCursor,
  type StreamCursor,
} from "@/lib/notification-stream-cursor";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const STREAM_TTL_MS = 240_000;
const HEARTBEAT_MS = 15_000;
const POLL_MS = 30_000;
const POLL_BATCH = 10;

export async function GET(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext({ access: { module: "dashboard", permission: "read" } });
  if (context instanceof NextResponse) return context;

  const { societyId, userId } = context;

  const encoder = new TextEncoder();
  // Curseur de la connexion précédente (reconnexion automatique d'EventSource), sinon fixé au
  // démarrage sur la dernière notification existante (audit A500).
  const resumedCursor = decodeStreamCursor(req.headers.get("last-event-id"));
  let cursor: StreamCursor = resumedCursor ?? { createdAt: new Date(0), id: "" };
  let cleanup: (() => void) | undefined;

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;

      const close = () => {
        if (closed) return;
        closed = true;
        cleanup?.();
        try {
          controller.close();
        } catch {
          // Le client a deja ferme la connexion.
        }
      };

      // Chaque message porte le curseur (`id:`) : à la reconnexion automatique, le navigateur
      // le renvoie dans `Last-Event-ID` et le flux reprend là où il s'était arrêté.
      const send = (data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`id: ${encodeStreamCursor(cursor)}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          close();
        }
      };

      const counts = async () => {
        const [unreadCount, urgentUnreadCount] = await Promise.all([
          prisma.notification.count({ where: { userId, societyId, isRead: false } }),
          prisma.notification.count({
            where: { userId, societyId, isRead: false, type: { in: URGENT_NOTIFICATION_TYPES } },
          }),
        ]);
        return { unreadCount, urgentUnreadCount };
      };

      controller.enqueue(encoder.encode("retry: 10000\n\n"));

      try {
        // Sans reprise : la dernière notification existante, déjà fournie au client par la
        // lecture de /api/notifications.
        if (!resumedCursor) {
          const latest = await prisma.notification.findFirst({
            where: { userId, societyId },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, createdAt: true },
          });
          if (latest) cursor = { createdAt: latest.createdAt, id: latest.id };
        }
        send({ type: "init", ...(await counts()) });
      } catch {
        close();
        return;
      }

      // Relevé toutes les 30 s des notifications non lues postérieures au curseur, de la plus
      // ancienne à la plus récente (le client fusionne par identifiant et retrie).
      const interval = setInterval(async () => {
        try {
          const newNotifs = await prisma.notification.findMany({
            where: { userId, societyId, isRead: false, ...afterStreamCursor(cursor) },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: POLL_BATCH,
          });

          if (newNotifs.length > 0) {
            const last = newNotifs[newNotifs.length - 1];
            cursor = { createdAt: last.createdAt, id: last.id };
            send({ type: "update", notifications: newNotifs, ...(await counts()) });
          }
        } catch {
          close();
        }
      }, POLL_MS);

      // Heartbeat toutes les 15s
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": heartbeat\n\n"));
        } catch {
          close();
        }
      }, HEARTBEAT_MS);

      // Vercel coupe les fonctions longues a 300s: on ferme proprement avant.
      const ttl = setTimeout(() => {
        send({ type: "reconnect" });
        close();
      }, STREAM_TTL_MS);

      cleanup = () => {
        clearInterval(interval);
        clearInterval(heartbeat);
        clearTimeout(ttl);
        req.signal.removeEventListener("abort", close);
      };

      req.signal.addEventListener("abort", close);
    },
    cancel() {
      cleanup?.();
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
