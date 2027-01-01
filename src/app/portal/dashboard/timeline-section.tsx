"use client";

import { useState, useEffect } from "react";
import { LeaseTimeline, type TimelineEvent } from "@/components/portal/lease-timeline";
import { usePortalFilters } from "@/components/portal/portal-filters";
import { STATUS_TONES } from "@/lib/labels/status-tone";

const categories: Record<TimelineEvent["type"], string> = {
  lease_start: "Baux", payment: "Paiements", invoice: "Factures",
  credit_note: "Avoirs", cancelled: "Annulations", ticket: "Tickets",
};

function validEvent(row: TimelineEvent) {
  return row && typeof row.id === "string" && typeof row.type === "string" && Object.hasOwn(categories, row.type)
    && typeof row.title === "string" && typeof row.date === "string" && Number.isFinite(Date.parse(row.date))
    && (row.description == null || typeof row.description === "string")
    && typeof row.statusLabel === "string" && STATUS_TONES.includes(row.tone);
}

export function TimelineSection() {
  const [attempt, setAttempt] = useState(0);
  const [events, setEvents] = useState<TimelineEvent[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setError("Le chargement de l’activité prend trop de temps.");
    }, 15000);
    async function load() {
      try {
        const res = await fetch("/api/portal/timeline", { signal: controller.signal, cache: "no-store" });
        if (!res.ok) throw new Error();
        const json = await res.json();
        if (!Array.isArray(json?.data) || !json.data.every(validEvent)) throw new Error();
        if (!controller.signal.aborted) setEvents(json.data);
      } catch {
        if (!controller.signal.aborted) setError("Impossible de charger l’activité récente.");
      } finally {
        window.clearTimeout(timeout);
      }
    }
    void load();
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [attempt]);

  if (error) return (
    <div className="space-y-2 py-3 text-sm">
      <p role="alert">{error}</p>
      <button type="button" className="min-h-11 underline" onClick={() => {
        setError(""); setAttempt(previous => previous + 1);
      }}>Réessayer le chargement</button>
    </div>
  );
  if (!events) return (
    <div role="status" className="space-y-4 text-sm">
      Chargement de l’activité…
      {[0, 1, 2, 3].map(i => <div key={i} aria-hidden="true" className="h-9 rounded bg-muted motion-safe:animate-pulse" />)}
    </div>
  );
  return <Activity events={events} />;
}

function Activity({ events }: { events: TimelineEvent[] }) {
  const { controls, visible } = usePortalFilters(events, event => ({
    date: event.date, text: [event.title, event.description].join(" "),
    tags: [categories[event.type], event.statusLabel],
  }), "Activité récente", true);
  return (
    <>
      {controls}
      {(!events.length || visible.length > 0) && <LeaseTimeline events={visible} />}
    </>
  );
}
