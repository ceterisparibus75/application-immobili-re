"use client";

/**
 * Liste des notifications partagée par la cloche de l'en-tête et la page /notifications.
 *
 * Une seule lecture de `/api/notifications` et un seul flux SSE (`/api/notifications/stream`)
 * pour toute l'application connectée : la cloche et la page lisaient chacune la même liste,
 * et une notification marquée lue sur la page restait non lue dans la cloche jusqu'au
 * retour sur l'onglet. Une page qui a besoin de plus d'éléments que la cloche (20) le
 * demande par `requestLimit` : la liste est alors relue une fois avec la limite la plus
 * haute demandée, et la cloche n'en affiche que les premiers.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSociety } from "@/providers/society-provider";
import type { Notification } from "@/generated/prisma/client";

/** Nombre d'éléments lus par défaut (ceux de la cloche). */
export const DEFAULT_NOTIFICATIONS_LIMIT = 20;
/** Plafond accepté par `/api/notifications`. */
export const MAX_NOTIFICATIONS_LIMIT = 100;

const FALLBACK_POLL_MS = 30_000;

interface NotificationsContextValue {
  notifications: Notification[];
  unreadCount: number;
  /** Vrai dès que la liste a été lue avec au moins la limite demandée. */
  loaded: boolean;
  /** Limite avec laquelle la liste affichée a été lue. */
  loadedLimit: number;
  /** Demande une liste d'au moins `limit` éléments (relue une fois si nécessaire). */
  requestLimit: (limit: number) => void;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  refresh: () => Promise<void>;
}

const NotificationsContext = createContext<NotificationsContextValue | null>(null);

/**
 * Ajoute en tête les notifications reçues par le flux qui ne sont pas déjà dans la liste,
 * dans l'ordre du plus récent au plus ancien, sans dépasser `limit`.
 */
export function mergeStreamNotifications(
  previous: Notification[],
  incoming: Notification[],
  limit: number,
): Notification[] {
  const known = new Set(previous.map((n) => n.id));
  // Le flux envoie les nouvelles notifications de la plus ancienne à la plus récente.
  const fresh = incoming.filter((n) => !known.has(n.id)).reverse();
  return [...fresh, ...previous].slice(0, limit);
}

export function NotificationsProvider({ children }: { children: React.ReactNode }) {
  const { activeSociety } = useSociety();
  const societyId = activeSociety?.id ?? null;
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loadedLimit, setLoadedLimit] = useState(0);
  // Limite demandée : lue par la lecture au moment où elle part (une page montée en même
  // temps que la cloche fixe la limite avant la première lecture, d'où une seule lecture).
  const limitRef = useRef(DEFAULT_NOTIFICATIONS_LIMIT);
  const startedRef = useRef(false);
  const esRef = useRef<EventSource | null>(null);

  const fetchNotifications = useCallback(async () => {
    if (!societyId) return;
    const limit = limitRef.current;
    try {
      const res = await fetch(`/api/notifications?limit=${limit}`);
      if (!res.ok) return;
      const json = (await res.json()) as { data: Notification[]; meta: { unreadCount: number } };
      setNotifications(json.data);
      setUnreadCount(json.meta.unreadCount);
      setLoadedLimit(limit);
    } catch {
      /* silencieux : la cloche garde la liste précédente */
    }
  }, [societyId]);

  const requestLimit = useCallback(
    (limit: number) => {
      const wanted = Math.min(Math.max(limit, DEFAULT_NOTIFICATIONS_LIMIT), MAX_NOTIFICATIONS_LIMIT);
      if (wanted <= limitRef.current) return;
      limitRef.current = wanted;
      // Avant la première lecture, celle-ci prendra la nouvelle limite.
      if (startedRef.current) void fetchNotifications();
    },
    [fetchNotifications],
  );

  useEffect(() => {
    if (!societyId) return;
    startedRef.current = true;
    void fetchNotifications();

    const es = new EventSource("/api/notifications/stream");
    esRef.current = es;
    es.onmessage = (e) => {
      const data = JSON.parse(e.data) as { type: string; unreadCount?: number; notifications?: Notification[] };
      if (data.unreadCount !== undefined) setUnreadCount(data.unreadCount);
      if (data.notifications?.length) {
        const incoming = data.notifications;
        setNotifications((prev) => mergeStreamNotifications(prev, incoming, limitRef.current));
      }
    };
    // Le serveur ferme volontairement le flux avant la limite Vercel ;
    // EventSource reconnecte automatiquement avec le retry transmis.
    es.onerror = () => {};

    // Repli seulement quand le flux est coupé et l'onglet visible : le flux interroge
    // déjà la base toutes les 30 s.
    const fallback = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (esRef.current?.readyState === EventSource.OPEN) return;
      void fetchNotifications();
    }, FALLBACK_POLL_MS);
    // Au retour sur l'onglet : liste et compteur relus une fois (lectures faites ailleurs).
    const onVisible = () => {
      if (document.visibilityState === "visible") void fetchNotifications();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      startedRef.current = false;
      es.close();
      esRef.current = null;
      clearInterval(fallback);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [societyId, fetchNotifications]);

  const markAllRead = useCallback(async () => {
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mark_all_read" }),
    });
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnreadCount(0);
  }, []);

  const markRead = useCallback(async (id: string) => {
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mark_read", ids: [id] }),
    });
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    setUnreadCount((c) => Math.max(0, c - 1));
  }, []);

  const value = useMemo<NotificationsContextValue>(
    () => ({
      notifications,
      unreadCount,
      loaded: loadedLimit > 0,
      loadedLimit,
      requestLimit,
      markRead,
      markAllRead,
      refresh: fetchNotifications,
    }),
    [notifications, unreadCount, loadedLimit, requestLimit, markRead, markAllRead, fetchNotifications],
  );

  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}

/** Liste partagée des notifications ; à utiliser sous `NotificationsProvider`. */
export function useNotifications(): NotificationsContextValue {
  const value = useContext(NotificationsContext);
  if (!value) {
    throw new Error("useNotifications doit être utilisé sous NotificationsProvider.");
  }
  return value;
}
