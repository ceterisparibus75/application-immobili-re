"use client";

import { formatDistanceToNow, format } from "date-fns";
import { fr } from "date-fns/locale";
import { Ban, Clock, CreditCard, FileText, Key, MessageSquare, ReceiptText } from "lucide-react";
import { cn } from "@/lib/utils";
import { STATUS_TONE_BADGE_CLASSES } from "@/lib/labels/status-tone";
import type { PortalTimelineEvent } from "@/lib/portal-timeline";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

/** Événement de la chronologie du portail (règles : `src/lib/portal-timeline.ts`). */
export type TimelineEvent = PortalTimelineEvent;

const EVENT_CONFIG: Record<string, { icon: React.ElementType; color: string }> = {
  lease_start: { icon: Key, color: "bg-success text-success-foreground" },
  payment: { icon: CreditCard, color: "bg-success text-success-foreground" },
  invoice: { icon: FileText, color: "bg-info text-info-foreground" },
  credit_note: { icon: ReceiptText, color: "bg-info text-info-foreground" },
  cancelled: { icon: Ban, color: "bg-neutral text-neutral-foreground" },
  ticket: { icon: MessageSquare, color: "bg-highlight text-highlight-foreground" },
};

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export function LeaseTimeline({ events }: { events: TimelineEvent[] }) {
  if (events.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
        <Clock className="h-8 w-8 mb-3 opacity-40" />
        <p className="text-sm">Aucun événement récent</p>
      </div>
    );
  }

  return (
    <div className="relative">
      {/* Vertical line */}
      <div className="absolute left-[17px] top-3 bottom-3 w-0.5 bg-border" />

      <div className="space-y-0">
        {events.map((event) => {
          const config = EVENT_CONFIG[event.type] ?? EVENT_CONFIG.invoice;
          const Icon = config.icon;

          return (
            <div key={event.id} className="relative flex gap-4 pb-6 last:pb-0">
              {/* Icon dot */}
              <div className={cn("relative z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full shadow-sm", config.color)}>
                <Icon className="h-4 w-4" />
              </div>

              {/* Content */}
              <div className="flex-1 min-w-0 pt-0.5">
                <div className="flex flex-col items-start justify-between gap-2 sm:flex-row [overflow-wrap:anywhere]">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground leading-snug">{event.title}</p>
                    {event.description && (
                      <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{event.description}</p>
                    )}
                  </div>
                  <span className={cn("max-w-full text-xs font-semibold px-2 py-0.5 rounded-full", STATUS_TONE_BADGE_CLASSES[event.tone])}>
                    {event.statusLabel}
                  </span>
                </div>
                <time dateTime={event.date} className="block text-xs text-muted-foreground mt-1">
                  {format(new Date(event.date), "dd MMM yyyy", { locale: fr })}
                  {" · "}
                  {formatDistanceToNow(new Date(event.date), { addSuffix: true, locale: fr })}
                </time>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
