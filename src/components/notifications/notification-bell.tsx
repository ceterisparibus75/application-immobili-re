"use client";

import { useState } from "react";
import {
  Bell, Check, Calendar, AlertTriangle, Wrench, FileSignature,
  CreditCard, TrendingUp, MessageSquare, Settings, Filter, Landmark, FileText,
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

const FILTER_OPTIONS: { value: UrgencyLevel | "all"; label: string }[] = [
  { value: "all", label: "Tout" },
  { value: "urgent", label: "Urgent" },
  { value: "action", label: "Actions" },
  { value: "info", label: "Info" },
];

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export function NotificationBell({ assigned = 0 }: { assigned?: number } = {}) {
  // Liste, compteur et flux temps réel partagés avec la page /notifications.
  const {
    notifications: allNotifications,
    unreadCount,
    urgentNotifications,
    urgentUnreadCount,
    actionError,
    dismissActionError,
    markRead,
    markAllRead,
  } = useNotifications();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<UrgencyLevel | "all">("all");

  // Filtrer AVANT de limiter (A499) : toute la liste chargée est filtrée, puis complétée
  // pour « Urgent » par les alertes urgentes lues à part par le serveur. « Urgent » = urgences
  // NON LUES seulement, les 20 plus récentes (décision du 16/12/2026, comme le compteur).
  const filtered =
    filter === "all"
      ? allNotifications.slice(0, DEFAULT_NOTIFICATIONS_LIMIT)
      : filter === "urgent"
        ? mergeStreamNotifications(
            urgentNotifications.filter((n) => !n.isRead),
            allNotifications.filter((n) => !n.isRead && notificationUrgencyOf(n) === "urgent"),
            DEFAULT_NOTIFICATIONS_LIMIT,
          )
        : allNotifications.filter((n) => notificationUrgencyOf(n) === filter).slice(0, DEFAULT_NOTIFICATIONS_LIMIT);

  // Alertes urgentes non lues : compteur du serveur, pas seulement les 20 premières.
  const urgentCount = urgentUnreadCount;
  const showAssigned = assigned > 0 && (filter === "all" || filter === "action");
  const assignmentText = assigned === 1 ? "1 tâche vous est assignée" : `${assigned} tâches vous sont assignées`;

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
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
      <DropdownMenuContent align="end" className="w-96 p-0">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-sm">Notifications</span>
            {unreadCount > 0 && (
              <span className="text-xs font-medium text-muted-foreground bg-secondary rounded-full px-1.5 py-0.5">
                {unreadCount} non lu{unreadCount > 1 ? "es" : "e"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {unreadCount > 0 && (
              <Button variant="ghost" size="sm" className="text-xs h-7 text-muted-foreground" onClick={markAllRead}>
                Tout marquer comme lu
              </Button>
            )}
            <Button asChild aria-label="Préférences" variant="ghost" size="icon" className="h-7 w-7" title="Préférences">
              <Link href="/notifications/preferences" onClick={() => setOpen(false)}>
                <Settings className="h-3.5 w-3.5 text-muted-foreground" />
              </Link>
            </Button>
          </div>
        </div>

        {actionError && (
          <div role="alert" className="flex items-start gap-2 px-4 py-2 border-b bg-destructive/5 text-xs text-destructive">
            <span className="flex-1">{actionError.message}</span>
            <button type="button" className="font-medium underline" onClick={actionError.retry}>
              Réessayer
            </button>
            <button type="button" aria-label="Fermer le message" className="text-muted-foreground" onClick={dismissActionError}>
              ×
            </button>
          </div>
        )}

        {/* Filter tabs */}
        <div className="flex items-center gap-1 px-3 py-2 border-b bg-muted/30">
          <Filter className="h-3 w-3 text-muted-foreground/40 mr-1" />
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              className={cn(
                "px-2 py-0.5 rounded-full text-xs font-medium transition-colors",
                filter === opt.value
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-secondary"
              )}
              onClick={() => setFilter(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Notification list */}
        <div className="max-h-96 overflow-y-auto">
          {showAssigned && (
            <Link href="/a-traiter?volet=assignees" prefetch={false} onClick={() => setOpen(false)}
              className="block border-b bg-primary/5 px-4 py-3 text-sm hover:bg-muted">
              <strong className="block">{assignmentText}</strong>
              <span className="text-primary underline underline-offset-2">Mes tâches assignées</span>
            </Link>
          )}
          {filtered.length === 0 && !showAssigned ? (
            <p className="text-sm text-muted-foreground text-center py-8">
              {filter === "all" ? "Aucune notification" : `Aucune notification ${FILTER_OPTIONS.find((o) => o.value === filter)?.label.toLowerCase()}`}
            </p>
          ) : (
            filtered.map((notif) => {
              const Icon = TYPE_ICONS[notif.type] ?? Bell;
              const urgency = notificationUrgencyOf(notif);
              const styles = URGENCY_STYLES[urgency];

              return (
                <NotificationRow
                  key={notif.id}
                  link={notif.link}
                  onOpen={() => setOpen(false)}
                  className={cn(
                    "flex gap-3 px-4 py-3 border-b last:border-b-0 hover:bg-accent/50 transition-colors",
                    !notif.isRead && styles.bg,
                  )}
                  onRead={notif.isRead ? undefined : () => markRead(notif.id)}
                >
                  <div className={cn("mt-0.5 shrink-0 h-7 w-7 rounded-lg flex items-center justify-center", styles.badge)}>
                    <Icon className="h-3.5 w-3.5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-0.5">
                      <p className={cn("text-sm font-medium truncate flex-1", !notif.isRead && "text-foreground")}>{notif.title}</p>
                      {urgency !== "info" && (
                        <span className={cn("text-xs font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-full shrink-0", styles.badge)}>
                          {styles.label}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-2">{notif.message}</p>
                    <p className="text-xs text-muted-foreground/60 mt-1">
                      {formatDistanceToNow(new Date(notif.createdAt), { addSuffix: true, locale: fr })}
                    </p>
                  </div>
                  {!notif.isRead && <div className="mt-2 shrink-0 h-2 w-2 rounded-full bg-primary animate-pulse" />}
                </NotificationRow>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="p-2 border-t flex items-center gap-2">
          <Button asChild variant="ghost" size="sm" className="w-full text-xs text-muted-foreground">
            <Link href="/notifications" className="flex-1" onClick={() => setOpen(false)}>
              Voir toutes les notifications
            </Link>
          </Button>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
