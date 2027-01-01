"use client";

import { readActiveSocietyCookie } from "@/lib/active-society-cookie";

/**
 * Liste des notifications partagée par la cloche de l'en-tête et la page /notifications.
 *
 * Une seule lecture de `/api/notifications` et au plus un flux SSE (`/api/notifications/stream`)
 * pour toute l'application connectée : la cloche et la page lisaient chacune la même liste,
 * et une notification marquée lue sur la page restait non lue dans la cloche jusqu'au
 * retour sur l'onglet. Une page qui a besoin de plus d'éléments que la cloche (20) le
 * demande par `requestLimit` : la liste est alors relue une fois avec la limite la plus
 * haute demandée, et la cloche n'en affiche que les premiers.
 *
 * Audit A498-A500 (16/12/2026) :
 * - une lecture marquée refusée par le serveur (HTTP ≠ 2xx ou panne réseau) ne change ni la
 *   liste ni les compteurs ; l'erreur est exposée (`actionError`, avec « Réessayer ») et, en cas
 *   de succès, les compteurs sont ceux relus par le serveur après l'écriture ;
 * - les alertes urgentes sont lues à part (`urgentNotifications`, `urgentUnreadCount`) : le filtre
 *   « Urgent » de la cloche ne dépend plus de la position de l'alerte dans la liste ;
 * - la fusion du flux se fait par identifiant, triée par date décroissante (puis identifiant),
 *   avant d'appliquer la limite.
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
import { compareNotificationsDesc, notificationUrgency } from "@/lib/notification-urgency";

/** Nombre d'éléments lus par défaut (ceux de la cloche). */
export const DEFAULT_NOTIFICATIONS_LIMIT = 20;
/** Plafond accepté par `/api/notifications`. */
export const MAX_NOTIFICATIONS_LIMIT = 100;

const FALLBACK_POLL_MS = 30_000;

/** Échec d'une action (lecture marquée) : message affiché et nouvelle tentative. */
export interface NotificationsActionError {
  message: string;
  retry: () => void;
}

export const MARK_READ_ERROR_MESSAGE =
  "La notification n'a pas pu être marquée comme lue : elle reste non lue. Réessayez.";
export const MARK_ALL_READ_ERROR_MESSAGE =
  "Les notifications n'ont pas pu être marquées comme lues : elles restent non lues. Réessayez.";

interface NotificationsContextValue {
  notifications: Notification[];
  unreadCount: number;
  /** Alertes urgentes (lues à part par le serveur, puis complétées par le flux). */
  urgentNotifications: Notification[];
  /** Nombre d'alertes urgentes non lues côté serveur. */
  urgentUnreadCount: number;
  /** Dernier échec d'une action, `null` sinon. */
  actionError: NotificationsActionError | null;
  dismissActionError: () => void;
  /** Vrai dès que la liste a été lue avec au moins la limite demandée. */
  loaded: boolean;
  /** Limite avec laquelle la liste affichée a été lue. */
  loadedLimit: number;
  /** Demande une liste d'au moins `limit` éléments (relue une fois si nécessaire). */
  requestLimit: (limit: number) => void;
  /** Vrai si le serveur a confirmé l'écriture ; sinon l'état est inchangé et `actionError` est renseigné. */
  markRead: (id: string) => Promise<boolean>;
  markAllRead: () => Promise<boolean>;
  refresh: () => Promise<void>;
}

const NotificationsContext = createContext<NotificationsContextValue | null>(null);

/**
 * Fusionne la liste connue et les notifications reçues : par identifiant (la version déjà
 * connue est gardée, avec son état de lecture local), triée de la plus récente à la plus
 * ancienne (date puis identifiant), PUIS limitée à `limit`. Audit A500 : les éléments reçus
 * étaient placés en tête sans tri, et des notifications anciennes écartaient les récentes.
 */
export function mergeStreamNotifications(
  previous: Notification[],
  incoming: Notification[],
  limit: number,
): Notification[] {
  const byId = new Map<string, Notification>();
  for (const n of incoming) byId.set(n.id, n);
  for (const n of previous) byId.set(n.id, n);
  return [...byId.values()].sort(compareNotificationsDesc).slice(0, limit);
}

interface MarkReadResponse {
  meta?: { unreadCount?: number; urgentUnreadCount?: number };
}

export function NotificationsProvider({ children }: { children: React.ReactNode }) {
  const { activeSociety } = useSociety();
  const societyId = activeSociety?.id ?? null;
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [urgentNotifications, setUrgentNotifications] = useState<Notification[]>([]);
  const [urgentUnreadCount, setUrgentUnreadCount] = useState(0);
  // Dernière action refusée (l'erreur affichée et « Réessayer » en sont dérivés).
  const [failedAction, setFailedAction] = useState<{ kind: "one"; id: string } | { kind: "all" } | null>(null);
  const [loadedLimit, setLoadedLimit] = useState(0);
  // Limite demandée : lue par la lecture au moment où elle part (une page montée en même
  // temps que la cloche fixe la limite avant la première lecture, d'où une seule lecture).
  const limitRef = useRef(DEFAULT_NOTIFICATIONS_LIMIT);
  const startedRef = useRef(false);
  const esRef = useRef<EventSource | null>(null);

  const fetchNotifications = useCallback(async () => {
    if (!societyId) return;
    const stillActive = () => {
      const current = readActiveSocietyCookie(document.cookie);
      return !current || current === societyId;
    };
    if (!stillActive()) return;
    const limit = limitRef.current;
    try {
      const res = await fetch(`/api/notifications?limit=${limit}`);
      if (!res.ok) return;
      const json = (await res.json()) as {
        data: Notification[];
        urgent?: Notification[];
        meta: { unreadCount: number; urgentUnreadCount?: number };
      };
      if (!stillActive()) return;
      setNotifications(json.data);
      setUnreadCount(json.meta.unreadCount);
      setUrgentNotifications(json.urgent ?? json.data.filter((n) => !n.isRead && notificationUrgency(n.type) === "urgent"));
      if (json.meta.urgentUnreadCount !== undefined) setUrgentUnreadCount(json.meta.urgentUnreadCount);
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

    // En HTTP/1.x, six flux persistants peuvent occuper toutes les connexions
    // de l’origine. Utiliser alors la relecture visible au même rythme que le flux.
    const navigation = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    // Le navigateur peut masquer le protocole. Ne réserver une connexion
    // persistante que lorsque le multiplexage est confirmé.
    let disposed = false;
    let observer: PerformanceObserver | undefined;
    function openStream(protocol?: string) {
      if (disposed || esRef.current || (protocol !== "h2" && protocol !== "h3")) return;
      const active = readActiveSocietyCookie(document.cookie);
      if (active && active !== societyId) return;
      observer?.disconnect();
      const es = new EventSource("/api/notifications/stream");
      esRef.current = es;
      es.onmessage = (e) => {
        const data = JSON.parse(e.data) as {
          type: string;
          unreadCount?: number;
          urgentUnreadCount?: number;
          notifications?: Notification[];
        };
        if (data.unreadCount !== undefined) setUnreadCount(data.unreadCount);
        if (data.urgentUnreadCount !== undefined) setUrgentUnreadCount(data.urgentUnreadCount);
        if (data.notifications?.length) {
          const incoming = data.notifications;
          setNotifications((prev) => mergeStreamNotifications(prev, incoming, limitRef.current));
          const urgent = incoming.filter((n) => notificationUrgency(n.type) === "urgent");
          if (urgent.length) {
            setUrgentNotifications((prev) => mergeStreamNotifications(prev, urgent, DEFAULT_NOTIFICATIONS_LIMIT));
          }
        }
      };
      // Le serveur ferme volontairement le flux avant la limite Vercel ;
      // EventSource reconnecte automatiquement avec le retry transmis.
      es.onerror = () => {};

    }
    openStream(navigation?.nextHopProtocol);
    // Une navigation servie par le service worker peut masquer le protocole.
    // Seules les nouvelles lectures de la liste sur cette origine font foi.
    if (!navigation?.nextHopProtocol && typeof PerformanceObserver !== "undefined") {
      observer = new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries()) {
          const resource = entry as PerformanceResourceTiming;
          if (resource.initiatorType !== "fetch") continue;
          const url = new URL(resource.name);
          if (url.origin === location.origin && url.pathname === "/api/notifications")
            openStream(resource.nextHopProtocol);
        }
      });
      observer.observe({entryTypes: ["resource"]});
    }
    void fetchNotifications();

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
      disposed = true;
      observer?.disconnect();
      esRef.current?.close();
      esRef.current = null;
      clearInterval(fallback);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [societyId, fetchNotifications]);

  /**
   * Envoie la lecture au serveur et ne modifie l'état partagé que si elle est confirmée
   * (HTTP 2xx) : un refus (503…) ou une panne réseau laisse liste et compteurs inchangés et
   * renseigne `actionError` (A498). Les compteurs renvoyés par le serveur remplacent ensuite
   * le calcul local (réconciliation).
   */
  const patchRead = useCallback(
    async (body: { action: "mark_read"; ids: string[] } | { action: "mark_all_read" }) => {
      try {
        const res = await fetch("/api/notifications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) return null;
        const json = (await res.json().catch(() => ({}))) as MarkReadResponse;
        return json.meta ?? {};
      } catch {
        return null;
      }
    },
    [],
  );

  const applyServerCounts = useCallback((meta: MarkReadResponse["meta"]) => {
    if (meta?.unreadCount !== undefined) setUnreadCount(meta.unreadCount);
    if (meta?.urgentUnreadCount !== undefined) setUrgentUnreadCount(meta.urgentUnreadCount);
  }, []);

  const markAllRead = useCallback(async (): Promise<boolean> => {
    const meta = await patchRead({ action: "mark_all_read" });
    if (!meta) {
      setFailedAction({ kind: "all" });
      return false;
    }
    setFailedAction(null);
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUrgentNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnreadCount(0);
    setUrgentUnreadCount(0);
    applyServerCounts(meta);
    return true;
  }, [patchRead, applyServerCounts]);

  const markRead = useCallback(async (id: string): Promise<boolean> => {
    const meta = await patchRead({ action: "mark_read", ids: [id] });
    if (!meta) {
      setFailedAction({ kind: "one", id });
      return false;
    }
    setFailedAction(null);
    const update = (list: Notification[]) => list.map((n) => (n.id === id ? { ...n, isRead: true } : n));
    setNotifications(update);
    setUrgentNotifications(update);
    // Les compteurs relus par le serveur après l'écriture font foi ; repli sur l'ancien
    // calcul local si la réponse ne les contient pas.
    if (meta.unreadCount === undefined) setUnreadCount((c) => Math.max(0, c - 1));
    applyServerCounts(meta);
    return true;
  }, [patchRead, applyServerCounts]);

  const dismissActionError = useCallback(() => setFailedAction(null), []);

  const actionError = useMemo<NotificationsActionError | null>(() => {
    if (!failedAction) return null;
    if (failedAction.kind === "all") {
      return { message: MARK_ALL_READ_ERROR_MESSAGE, retry: () => void markAllRead() };
    }
    const { id } = failedAction;
    return { message: MARK_READ_ERROR_MESSAGE, retry: () => void markRead(id) };
  }, [failedAction, markRead, markAllRead]);

  const value = useMemo<NotificationsContextValue>(
    () => ({
      notifications,
      unreadCount,
      urgentNotifications,
      urgentUnreadCount,
      actionError,
      dismissActionError,
      loaded: loadedLimit > 0,
      loadedLimit,
      requestLimit,
      markRead,
      markAllRead,
      refresh: fetchNotifications,
    }),
    [
      notifications,
      unreadCount,
      urgentNotifications,
      urgentUnreadCount,
      actionError,
      dismissActionError,
      loadedLimit,
      requestLimit,
      markRead,
      markAllRead,
      fetchNotifications,
    ],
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
