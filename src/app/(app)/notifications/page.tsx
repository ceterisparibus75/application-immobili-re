"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Bell, Check, CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { DEFAULT_NOTIFICATIONS_LIMIT, MARK_ALL_READ_ERROR_MESSAGE, MAX_NOTIFICATIONS_LIMIT, useNotifications } from "@/providers/notifications-provider";
import { formatDistanceToNow } from "date-fns";
import { fr } from "date-fns/locale";
import { NotificationRow } from "@/components/notifications/notification-row";

import { readActiveSocietyCookie } from "@/lib/active-society-cookie";
import { useSociety } from "@/providers/society-provider";
import { InboxFilters, initial, labels, selectInbox } from "./inbox-view";

const paris = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short",
});

const TYPE_COLORS: Record<string, string> = {
  BAIL_EXPIRING: "bg-warning-soft text-warning",
  INVOICE_OVERDUE: "bg-danger-soft text-danger",
  DIAGNOSTIC_EXPIRING: "bg-warning-soft text-warning",
  PAYMENT_RECEIVED: "bg-success-soft text-success",
  MAINTENANCE_COMPLETED: "bg-info-soft text-info",
  DOCUMENT_SIGNED: "bg-highlight-soft text-highlight",
  SEPA_PAYMENT_FAILED: "bg-danger-soft text-danger",
  SEPA_PAYMENT_CONFIRMED: "bg-success-soft text-success",
  INSURANCE_EXPIRING: "bg-warning-soft text-warning",
};

const PAGE_LIMIT = MAX_NOTIFICATIONS_LIMIT;

export default function NotificationsPage() {
  const { activeSociety } = useSociety();
  if (!activeSociety) return <p role="status">Sélectionnez une société pour consulter les notifications.</p>;
  return <Inbox key={activeSociety.id} societyId={activeSociety.id} />;
}

function Inbox({ societyId }: { societyId: string }) {
  const [filters, setFilters] = useState(initial);
  const [stale, setStale] = useState(false);
  function checkScope() {
    const current = readActiveSocietyCookie(document.cookie);
    if (!current || current === societyId) return true;
    setStale(true);
    return false;
  }
  // Même liste que la cloche (une seule lecture, un seul flux temps réel) : la page demande
  // simplement plus d'éléments, et ce qui est marqué lu ici l'est aussi dans la cloche.
  const {
    notifications,
    unreadCount,
    urgentNotifications,
    urgentUnreadCount,
    loadedLimit,
    requestLimit,
    markRead,
    markAllRead,
    actionError,
    dismissActionError,
  } = useNotifications();

  useEffect(() => { requestLimit(PAGE_LIMIT); }, [requestLimit]);

  // Chargement tant que la liste n'a pas été lue, ou qu'elle l'a été avec une limite plus
  // basse (celle de la cloche) et qu'il peut rester des notifications à afficher.
  const loading = loadedLimit === 0 || (loadedLimit < PAGE_LIMIT && notifications.length >= loadedLimit);

  if (stale || [...notifications, ...urgentNotifications].some(n => n.societyId !== societyId)) {
    return <p role="status">Changement de société. Actualisez la page si la liste ne se recharge pas.</p>;
  }
  const { rows, narrowed, invalid, available } = selectInbox(notifications, urgentNotifications, filters);
  const urgent = filters.view === "urgent";
  const blockAll = narrowed || loading;
  const retryAll = actionError?.message === MARK_ALL_READ_ERROR_MESSAGE;
  return (
    <div className="space-y-5 p-3 sm:p-6" onClickCapture={event => {
      if (!checkScope()) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Bell className="h-6 w-6" />
          <h1 className="text-2xl font-bold">Notifications</h1>
          {unreadCount > 0 && (
            <Badge variant="destructive">{unreadCount} non lue{unreadCount > 1 ? "s" : ""}</Badge>
          )}
        </div>
        {unreadCount > 0 && (
          <Button variant="outline" size="sm" disabled={blockAll} onClick={markAllRead} className="gap-2">
            <CheckCheck className="h-4 w-4" />
            Tout marquer comme lu
          </Button>
        )}
      </div>

      <Link href="/notifications/affectations" className="inline-block text-sm font-medium underline">
        Historique de mes affectations
      </Link>

      <InboxFilters filters={filters} update={setFilters} urgentCount={urgentUnreadCount} />
      {invalid && <p role="alert">La date de début doit précéder ou égaler la date de fin.</p>}
      {!loading && !invalid && <div className="space-y-1 text-sm text-muted-foreground">
        <p role="status">{rows.length} sur {available} dans cette liste · {rows.filter(n => !n.isRead).length} à lire</p>
        <p>{urgent
          ? `Vue limitée aux ${DEFAULT_NOTIFICATIONS_LIMIT} urgences non lues les plus récentes. Le compteur couvre toutes les urgences non lues.`
          : `Recherche limitée aux ${PAGE_LIMIT} notifications les plus récentes. Les affectations plus anciennes restent dans l’historique.`}</p>
        {unreadCount > 0 && <p>{narrowed
          ? "Réinitialisez la vue avant de tout marquer comme lu."
          : "La lecture globale inclut les notifications plus anciennes de cette société."}</p>}
      </div>}

      {/* Lecture refusée par le serveur (A498) : rien n'est marqué lu, l'erreur est signalée. */}
      {actionError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <span className="flex-1">{actionError.message}</span>
          <Button variant="outline" size="sm" disabled={blockAll && retryAll} onClick={actionError.retry}>
            Réessayer
          </Button>
          <Button variant="ghost" size="sm" onClick={dismissActionError}>
            Fermer
          </Button>
        </div>
      )}

      {loading ? (
        <div className="space-y-2">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-20 rounded-lg bg-muted animate-pulse" />
          ))}
        </div>
      ) : invalid ? null : rows.length === 0 && (narrowed || notifications.length > 0) ? (
        <p className="rounded-lg border p-4">Aucun résultat dans cette liste. Modifiez les critères ou réinitialisez la vue.</p>
      ) : !rows.length ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-muted-foreground">
            <Bell className="h-12 w-12 mb-4 opacity-30" />
            <p className="text-lg font-medium">Aucune notification</p>
            <p className="text-sm">Vous recevrez ici des alertes importantes sur vos baux, factures et documents.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {rows.map((notif) => (
            <Card
              key={notif.id}
              className={cn("relative transition-colors hover:bg-accent/30", !notif.isRead && "border-primary/30 bg-primary/5")}
            >
              <CardContent className="p-0">
                <NotificationRow
                  link={notif.link}
                  onRead={notif.isRead ? undefined : () => { if (checkScope()) void markRead(notif.id); }}
                  className={cn("block break-words p-4", !notif.isRead && "pr-16")}
                >
                  <div className="flex items-start gap-2 flex-wrap">
                    <Badge variant="outline" className={cn("text-xs", TYPE_COLORS[notif.type])}>
                      {labels[notif.type] ?? notif.type}
                    </Badge>
                    {!notif.isRead && <div className="h-2 w-2 rounded-full bg-primary mt-1.5" />}
                  </div>
                  <p className="font-medium text-sm mt-1">{notif.title}</p>
                  <p className="text-sm text-muted-foreground mt-0.5">{notif.message}</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    <time dateTime={new Date(notif.createdAt).toISOString()}>{paris.format(new Date(notif.createdAt))} (Paris)</time> ·{" "}
                    {formatDistanceToNow(new Date(notif.createdAt), { addSuffix: true, locale: fr })}
                  </p>
                </NotificationRow>
                {!notif.isRead && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="absolute right-4 top-4 h-8 w-8"
                    onClick={() => markRead(notif.id)}
                    aria-label={`Marquer comme lu · ${notif.title}`}
                    title="Marquer comme lu"
                  >
                    <Check className="h-4 w-4" />
                  </Button>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
