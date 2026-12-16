"use client";

import { useEffect } from "react";
import { Bell, Check, CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { MAX_NOTIFICATIONS_LIMIT, useNotifications } from "@/providers/notifications-provider";
import { formatDistanceToNow, format } from "date-fns";
import { fr } from "date-fns/locale";
import Link from "next/link";

const TYPE_LABELS: Record<string, string> = {
  BAIL_EXPIRING: "Bail",
  INVOICE_OVERDUE: "Facture",
  DIAGNOSTIC_EXPIRING: "Diagnostic",
  PAYMENT_RECEIVED: "Paiement",
  MAINTENANCE_COMPLETED: "Maintenance",
  DOCUMENT_SIGNED: "Signature",
  SEPA_PAYMENT_FAILED: "SEPA",
  SEPA_PAYMENT_CONFIRMED: "SEPA",
  INSURANCE_EXPIRING: "Assurance",
};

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
  // Même liste que la cloche (une seule lecture, un seul flux temps réel) : la page demande
  // simplement plus d'éléments, et ce qui est marqué lu ici l'est aussi dans la cloche.
  const {
    notifications,
    unreadCount,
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

  return (
    <div className="space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Bell className="h-6 w-6" />
          <h1 className="text-2xl font-bold">Notifications</h1>
          {unreadCount > 0 && (
            <Badge variant="destructive">{unreadCount} non lue{unreadCount > 1 ? "s" : ""}</Badge>
          )}
        </div>
        {unreadCount > 0 && (
          <Button variant="outline" size="sm" onClick={markAllRead} className="gap-2">
            <CheckCheck className="h-4 w-4" />
            Tout marquer comme lu
          </Button>
        )}
      </div>

      {/* Lecture refusée par le serveur (A498) : rien n'est marqué lu, l'erreur est signalée. */}
      {actionError && (
        <div role="alert" className="flex items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <span className="flex-1">{actionError.message}</span>
          <Button variant="outline" size="sm" onClick={actionError.retry}>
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
      ) : notifications.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-muted-foreground">
            <Bell className="h-12 w-12 mb-4 opacity-30" />
            <p className="text-lg font-medium">Aucune notification</p>
            <p className="text-sm">Vous recevrez ici des alertes importantes sur vos baux, factures et documents.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {notifications.map((notif) => (
            <Card
              key={notif.id}
              className={cn("transition-colors cursor-pointer hover:bg-accent/30", !notif.isRead && "border-primary/30 bg-primary/5")}
              onClick={() => { if (!notif.isRead) markRead(notif.id); }}
            >
              <CardContent className="flex gap-4 p-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-start gap-2 flex-wrap">
                    <Badge variant="outline" className={cn("text-xs", TYPE_COLORS[notif.type])}>
                      {TYPE_LABELS[notif.type] ?? notif.type}
                    </Badge>
                    {!notif.isRead && <div className="h-2 w-2 rounded-full bg-primary mt-1.5" />}
                  </div>
                  {notif.link ? (
                    <Link href={notif.link} className="block mt-1">
                      <p className="font-medium text-sm">{notif.title}</p>
                    </Link>
                  ) : (
                    <p className="font-medium text-sm mt-1">{notif.title}</p>
                  )}
                  <p className="text-sm text-muted-foreground mt-0.5">{notif.message}</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    {format(new Date(notif.createdAt), "dd/MM/yyyy HH:mm")} ·{" "}
                    {formatDistanceToNow(new Date(notif.createdAt), { addSuffix: true, locale: fr })}
                  </p>
                </div>
                {!notif.isRead && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="shrink-0 h-8 w-8"
                    onClick={(e) => { e.stopPropagation(); markRead(notif.id); }}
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
