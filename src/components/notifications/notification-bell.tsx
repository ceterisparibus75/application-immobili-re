"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useSociety } from "@/providers/society-provider";
import { readActiveSocietyCookie } from "@/lib/active-society-cookie";
import {
  Bell, Check, Calendar, AlertTriangle, Wrench, FileSignature,
  CreditCard, TrendingUp, MessageSquare, Settings, Landmark, FileText, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  DEFAULT_NOTIFICATIONS_LIMIT,
  MARK_ALL_READ_ERROR_MESSAGE,
  mergeStreamNotifications,
  useNotifications,
} from "@/providers/notifications-provider";
import { notificationUrgency, type NotificationUrgency } from "@/lib/notification-urgency";
import { formatDistanceToNow } from "date-fns";
import { fr } from "date-fns/locale";
import Link from "next/link";
import { NotificationRow } from "@/components/notifications/notification-row";
import type { NotificationType } from "@/generated/prisma/client";
import { isSignatureActionLink } from "@/lib/signature-notification";

/* ------------------------------------------------------------------ */
/*  Config                                                             */
/* ------------------------------------------------------------------ */

const TYPE_ICONS: Record<NotificationType, React.ElementType> = {
  WORK_ITEM_ASSIGNED: Bell,
  BAIL_EXPIRING: Calendar,
  INVOICE_OVERDUE: AlertTriangle,
  DIAGNOSTIC_EXPIRING: AlertTriangle,
  PAYMENT_RECEIVED: Check,
  MAINTENANCE_COMPLETED: Wrench,
  DOCUMENT_SIGNED: FileSignature,
  SEPA_PAYMENT_FAILED: AlertTriangle,
  SEPA_PAYMENT_CONFIRMED: CreditCard,
  INSURANCE_EXPIRING: AlertTriangle,
  RENT_REVISION: TrendingUp,
  TICKET_CREATED: MessageSquare,
  TICKET_REPLY: MessageSquare,
  TICKET_STATUS_CHANGED: MessageSquare,
  BANK_CONSENT_EXPIRING: Landmark,
  DOCUMENT_RECEIVED: FileText,
  WEBHOOK_DISABLED: AlertTriangle,
};

// Niveau d'urgence : règle unique `src/lib/notification-urgency.ts` (cloche, page, serveur).
type UrgencyLevel = NotificationUrgency;

/**
 * Ton d'une notification : celui de son type, sauf une demande de signature à
 * reprendre (lien `?signature=<id>` : vérification DocuSign interrompue,
 * enveloppe introuvable) qui est une action à faire, sans nouveau type
 * d'enum (relecture R13, 16/12/2026).
 */
function notificationUrgencyOf(notif: { type: NotificationType; link?: string | null }): UrgencyLevel {
  if (notif.type === "DOCUMENT_SIGNED" && isSignatureActionLink(notif.link)) return "action";
  return notificationUrgency(notif.type);
}

const URGENCY_STYLES: Record<UrgencyLevel, { icon: string; bg: string; badge: string; label: string }> = {
  urgent: {
    icon: "text-destructive",
    bg: "bg-destructive/5 border-l-2 border-l-destructive",
    badge: "bg-destructive/10 text-destructive",
    label: "Urgent",
  },
  action: {
    icon: "text-warning",
    bg: "bg-warning/5 border-l-2 border-l-warning",
    badge: "bg-warning/10 text-warning",
    label: "Action requise",
  },
  info: {
    icon: "text-info",
    bg: "",
    badge: "bg-info/10 text-info",
    label: "Information",
  },
};

type Filter = UrgencyLevel | "all" | "assignments";
const parisDate = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "medium",
});
const FILTER_OPTIONS: { value: Filter; label: string }[] = [
  { value: "all", label: "Tout" },
  { value: "urgent", label: "Urgent" },
  { value: "action", label: "Actions" },
  { value: "info", label: "Info" },
  { value: "assignments", label: "Affectations" },
];

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export function NotificationBell({ assigned = 0 }: { assigned?: number } = {}) {
  const { activeSociety } = useSociety();
  return <ScopedBell key={activeSociety?.id} societyId={activeSociety?.id} assigned={assigned} />;
}

// The menu contains ordinary links and buttons rather than Radix menu items.
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Tab") return;
  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("*"))
    .filter(node => node.tabIndex >= 0 && !node.matches(":disabled"));
  if (!controls.length) return;
  event.preventDefault();
  const current = controls.indexOf(document.activeElement as HTMLElement);
  const next = current < 0 ? (event.shiftKey ? controls.length - 1 : 0)
    : (current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
  controls[next].focus();
}

function ScopedBell({ societyId, assigned }: { societyId?: string; assigned: number }) {
  const {
    notifications, unreadCount, urgentNotifications, urgentUnreadCount, loadedLimit,
    actionError, dismissActionError, markRead, markAllRead,
  } = useNotifications();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<number | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const busy = useRef(false);
  const [stale, setStale] = useState(false);
  const mixed = !societyId || notifications.some(n => n.societyId !== societyId)
    || urgentNotifications.some(n => n.societyId !== societyId);

  function checkScope() {
    const current = readActiveSocietyCookie(document.cookie);
    if (current && current !== societyId) {
      setStale(true);
      return false;
    }
    return !mixed && !stale;
  }

  useEffect(() => {
    if (!open) return;
    function verify() {
      const current = readActiveSocietyCookie(document.cookie);
      if (current && current !== societyId) setStale(true);
    }
    const timer = setInterval(verify, 1000);
    window.addEventListener("focus", verify);
    return () => { clearInterval(timer); window.removeEventListener("focus", verify); };
  }, [open, societyId]);

  function changeView(next: Filter, unread: boolean) {
    setFilter(next);
    setUnreadOnly(unread);
    setExpanded(null);
    setConfirmation(null);
  }

  function toggle(value: boolean) {
    if (value) checkScope();
    else changeView("all", false);
    setOpen(value);
  }

  const restricted = filter !== "all" || unreadOnly;
  const canMarkAll = !restricted && loadedLimit > 0 && unreadCount > 0;
  const retryAll = actionError?.message === MARK_ALL_READ_ERROR_MESSAGE;
  async function read(id?: string) {
    if (!checkScope() || busy.current) return;
    if (!id && (!canMarkAll || confirmation !== unreadCount)) return;
    busy.current = true;
    setPending(id ?? "all");
    setConfirmation(null);
    try {
      if (id) await markRead(id);
      else await markAllRead();
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  // Filter before limiting, including urgent unread alerts outside the latest batch.
  const source = notifications.filter(n => {
    if (filter === "urgent") return !n.isRead && notificationUrgencyOf(n) === "urgent";
    if (unreadOnly && n.isRead) return false;
    if (filter === "assignments") return n.type === "WORK_ITEM_ASSIGNED";
    return filter === "all" || notificationUrgencyOf(n) === filter;
  });
  const filtered = filter === "urgent"
    ? mergeStreamNotifications(urgentNotifications.filter(n => !n.isRead), source, DEFAULT_NOTIFICATIONS_LIMIT)
    : source.slice(0, DEFAULT_NOTIFICATIONS_LIMIT);
  const urgentCount = urgentUnreadCount;
  const showAssigned = assigned > 0 && (filter === "all" || filter === "action" || filter === "assignments");
  const assignmentText = assigned === 1 ? "1 tâche vous est assignée" : `${assigned} tâches vous sont assignées`;

  if (mixed || stale) return <Button variant="ghost" size="icon" aria-label="Notifications"
    title="Actualisez la page pour retrouver les notifications de votre société" disabled><Bell /></Button>;

  return (
    <DropdownMenu open={open} onOpenChange={toggle}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label="Notifications">
          {assigned > 0 && <span aria-hidden="true" className="absolute bottom-1 left-1 size-2 rounded-full bg-primary ring-2 ring-background" />}
          <span className="sr-only" role="status">{assigned > 0 ? assignmentText : ""}</span>
          <Bell className={cn("h-4 w-4", urgentCount > 0 && "text-destructive")} />
          {unreadCount > 0 && (
            <Badge className={cn(
              "absolute -top-1 -right-1 h-4 min-w-[1rem] px-1 text-xs border-0",
              urgentCount > 0
                ? "bg-destructive text-destructive-foreground"
                : "bg-primary text-primary-foreground"
            )}>
              {unreadCount > 99 ? "99+" : unreadCount}
            </Badge>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} onKeyDown={moveFocus}
        onClickCapture={event => {
          if (!checkScope()) { event.preventDefault(); event.stopPropagation(); }
        }}
        className="w-[min(26rem,calc(100vw-1rem))] max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto overscroll-contain scroll-pt-16 p-0">
        {/* Header */}
        <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-1 border-b bg-popover px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-sm">Notifications</span>
            {unreadCount > 0 && (
              <span className="text-xs font-medium text-muted-foreground bg-secondary rounded-full px-1.5 py-0.5">
                {unreadCount} non lu{unreadCount > 1 ? "es" : "e"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Button asChild aria-label="Préférences" variant="ghost" size="icon" className="h-7 w-7" title="Préférences">
              <Link href="/notifications/preferences" onClick={() => toggle(false)}>
                <Settings className="h-3.5 w-3.5 text-muted-foreground" />
              </Link>
            </Button>
            <Button variant="ghost" size="icon" aria-label="Fermer les notifications" onClick={() => toggle(false)}>
              <X className="size-4" />
            </Button>
          </div>
        </div>

        {actionError && (
          <div role="alert" className="flex items-start gap-2 px-4 py-2 border-b bg-destructive/5 text-xs text-destructive">
            <span className="flex-1">{actionError.message}</span>
            <button type="button" className="font-medium underline disabled:opacity-50"
              disabled={Boolean(pending) || (retryAll && !canMarkAll)}
              onClick={() => retryAll ? setConfirmation(unreadCount) : actionError.retry()}>
              Réessayer
            </button>
            <button type="button" aria-label="Fermer le message" className="text-muted-foreground" onClick={dismissActionError}>
              ×
            </button>
          </div>
        )}

        {/* Filter tabs */}
        <div className="flex flex-wrap items-center gap-1 px-3 py-2 bg-muted/30">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.value} aria-pressed={filter === opt.value} type="button"
              className={cn(
                "px-2 min-h-9 rounded-full text-xs font-medium transition-colors",
                filter === opt.value
                  ? "bg-primary text-primary-foreground font-bold ring-1 ring-inset"
                  : "text-muted-foreground hover:bg-secondary"
              )}
              onClick={() => changeView(opt.value, opt.value === "urgent" ? false : unreadOnly)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs">
          {filter !== "urgent" && <button type="button" aria-pressed={unreadOnly}
            className="min-h-9 rounded-md border px-2 aria-pressed:font-bold aria-pressed:ring-1"
            onClick={() => changeView(filter, !unreadOnly)}>Non lues uniquement</button>}
          <span aria-live="polite">{filter === "urgent"
            ? `Urgences non lues · ${filtered.length} sur ${urgentCount}`
            : `${filtered.length} avis affiché${filtered.length > 1 ? "s" : ""} · ${DEFAULT_NOTIFICATIONS_LIMIT} max.`}</span>
        </div>
        {canMarkAll && <div className="border-b px-3 py-1 text-xs">
          {confirmation === unreadCount ? <>
            <p>Marquer tous les avis de cette société comme lus, y compris ceux hors de la liste ?</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" className="min-h-9 font-semibold underline" disabled={Boolean(pending)}
                onClick={() => void read()}>Confirmer la lecture globale</button>
              <button type="button" className="min-h-9 underline" onClick={() => setConfirmation(null)}>Annuler</button>
            </div>
          </> : <button type="button" disabled={Boolean(pending)} className="min-h-9 underline"
            onClick={() => setConfirmation(unreadCount)}>Tout marquer comme lu</button>}
        </div>}
        <div key={filter + String(unreadOnly)} className="max-h-96 overflow-y-auto">
          {showAssigned && (
            <Link href="/a-traiter?volet=assignees" prefetch={false} onClick={() => toggle(false)}
              className="block border-b bg-primary/5 px-4 py-3 text-sm hover:bg-muted">
              <strong className="block">{assignmentText}</strong>
              <span className="text-primary underline underline-offset-2">Mes tâches assignées</span>
            </Link>
          )}
          {filter === "assignments" && <Link href="/notifications/affectations" prefetch={false}
            className="block border-b px-4 py-3 text-sm underline" onClick={() => toggle(false)}>
            Historique de mes affectations
          </Link>}
          {filtered.length === 0 && (!showAssigned || filter === "assignments" || unreadOnly) ? (
            <p className="text-sm text-muted-foreground text-center py-8">
              {filter === "assignments" ? "Aucun avis d’affectation dans cette sélection." :
               unreadOnly ? "Aucun avis non lu dans cette sélection." :
               filter === "all" ? "Aucune notification" : `Aucune notification ${FILTER_OPTIONS.find((o) => o.value === filter)?.label.toLowerCase()}`}
            </p>
          ) : (
            filtered.map((notif) => {
              const Icon = TYPE_ICONS[notif.type] ?? Bell;
              const urgency = notificationUrgencyOf(notif);
              const styles = URGENCY_STYLES[urgency];

              return (
                <div key={notif.id} className="border-b last:border-b-0">
                  <NotificationRow
                    link={notif.link}
                    onOpen={() => toggle(false)}
                    className={cn(
                      "flex gap-3 px-4 pt-3 pb-1 hover:bg-accent/50 transition-colors",
                      !notif.isRead && styles.bg,
                    )}
                    onRead={notif.isRead ? undefined : () => void read(notif.id)}
                  >
                    <div className={cn("mt-0.5 shrink-0 h-7 w-7 rounded-lg flex items-center justify-center", styles.badge)}>
                      <Icon className="h-3.5 w-3.5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="mb-0.5 flex flex-wrap items-center gap-2">
                        <p className={cn("text-sm font-medium min-w-0 grow basis-36 break-words", expanded !== notif.id && "truncate", !notif.isRead && "text-foreground")}>{notif.title}</p>
                        {urgency !== "info" && (
                          <span className={cn("text-xs font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-full shrink-0", styles.badge)}>
                            {styles.label}
                          </span>
                        )}
                      </div>
                      <p className={cn("text-xs text-muted-foreground break-words whitespace-pre-wrap", expanded !== notif.id && "line-clamp-2")}>{notif.message}</p>
                      <p className="text-xs text-muted-foreground/60 mt-1">
                        <time dateTime={new Date(notif.createdAt).toISOString()}>
                          {expanded === notif.id ? parisDate.format(new Date(notif.createdAt)) + " (Paris)"
                            : formatDistanceToNow(new Date(notif.createdAt), { addSuffix: true, locale: fr })}
                        </time>
                      </p>
                    </div>
                    {!notif.isRead && <div className="mt-2 shrink-0 h-2 w-2 rounded-full bg-primary animate-pulse" />}
                  </NotificationRow>
                  <div className="flex flex-wrap gap-x-4 px-4 text-xs sm:pl-14">
                    <button type="button" aria-expanded={expanded === notif.id}
                      className="min-h-9 underline" onClick={() => setExpanded(expanded === notif.id ? null : notif.id)}>
                      {expanded === notif.id ? "Réduire" : "Détails"}
                    </button>
                    {!notif.isRead && <button type="button" disabled={Boolean(pending)} className="min-h-9 underline disabled:opacity-50"
                      onClick={() => void read(notif.id)}>{pending === notif.id ? "Lecture en cours…" : "Marquer comme lu"}</button>}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="p-2 border-t flex items-center gap-2">
          <Button asChild variant="ghost" size="sm" className="w-full text-xs text-muted-foreground">
            <Link href="/notifications" className="flex-1" onClick={() => toggle(false)}>
              Voir toutes les notifications
            </Link>
          </Button>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
