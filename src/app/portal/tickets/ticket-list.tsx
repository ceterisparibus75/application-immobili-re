"use client";

import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { TicketPriorityBadge, TicketStatusBadge } from "@/components/ui/status-badge";
import { TICKET_STATUSES, TICKET_PRIORITIES, TICKET_CATEGORIES, TICKET_STATUS_LABELS, TICKET_CATEGORY_LABELS, TICKET_PRIORITY_LABELS } from "@/validations/ticket";

const ticketsSchema = z.array(z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]+$/), ticketNumber: z.string().min(1), subject: z.string(),
  status: z.enum(TICKET_STATUSES), priority: z.enum(TICKET_PRIORITIES), category: z.enum(TICKET_CATEGORIES),
  createdAt: z.string().datetime({ offset: true }), _count: z.object({ messages: z.number().int().nonnegative() }),
}));
type Ticket = z.infer<typeof ticketsSchema>[number];
const initial = { query: "", status: "", category: "", priority: "", order: "" };
const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const field = "block min-h-11 w-full rounded-md border bg-background px-2 text-base";
const choices = [
  { key: "status", label: "État", options: [["active", "Non résolues"], ...TICKET_STATUSES.map(k => [k, TICKET_STATUS_LABELS[k]])] },
  { key: "category", label: "Catégorie", options: TICKET_CATEGORIES.map(k => [k, TICKET_CATEGORY_LABELS[k]]) },
  { key: "priority", label: "Priorité", options: TICKET_PRIORITIES.map(k => [k, TICKET_PRIORITY_LABELS[k]]) },
  { key: "order", label: "Ordre", options: [["recent", "Plus récentes"], ["old", "Plus anciennes"], ["urgent", "Priorité décroissante"]] },
] as const;

export function TicketList({ revision }: { revision: number }) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [filters, set] = useState(initial);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      controller.abort();
      setError("Délai dépassé. La liste n’a pas pu être chargée.");
      setLoading(false);
    }, 15000);
    async function load() {
      setLoading(true);
      setError("");
      try {
        const res = await fetch("/api/portal/tickets", { signal: controller.signal, cache: "no-store" });
        if (controller.signal.aborted) return;
        if (res.status === 401) {
          setError("Session expirée. Reconnectez-vous pour consulter vos demandes.");
          return;
        }
        if (!res.ok) throw new Error();
        const data = ticketsSchema.parse((await res.json()).data);
        if (!controller.signal.aborted) setTickets(data);
      } catch {
        if (!controller.signal.aborted) setError("Impossible de charger vos demandes.");
      } finally {
        window.clearTimeout(timer);
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [retry, revision]);

  if (loading) return <p role="status">Chargement des demandes…</p>;
  if (error) return <div><p role="alert">{error}</p>
    <button className="min-h-11 underline" onClick={() => setRetry(i => i + 1)}>Réessayer</button></div>;
  if (!tickets.length) return <p>Aucune demande enregistrée.</p>;

  const words = normalize(filters.query).split(" ");
  const visible = tickets.filter(ticket => {
    if (filters.status === "active" ? ["RESOLU", "FERME"].includes(ticket.status) :
      filters.status && ticket.status !== filters.status) return false;
    if (filters.category && ticket.category !== filters.category) return false;
    if (filters.priority && ticket.priority !== filters.priority) return false;
    const text = normalize(ticket.ticketNumber + " " + ticket.subject);
    return words.every(word => text.includes(word));
  });
  if (filters.order) visible.sort((a, b) => {
    if (filters.order === "urgent") {
      const diff = TICKET_PRIORITIES.indexOf(b.priority) - TICKET_PRIORITIES.indexOf(a.priority);
      if (diff) return diff;
    }
    return (filters.order === "old" ? 1 : -1) * (Date.parse(a.createdAt) - Date.parse(b.createdAt));
  });

  return <section aria-label="Liste des demandes" className="space-y-3">
    <label className="block">Sujet ou numéro
      <input ref={search} type="search" className={field} autoComplete="off" maxLength={200} value={filters.query}
        onChange={e => set({ ...filters, query: e.target.value })} />
    </label>
    <details>
      <summary className="cursor-pointer py-3">Filtrer et trier</summary>
      <div className="grid gap-2 sm:grid-cols-2">
        {choices.map(({ key, label, options }) => <label key={key} className="min-w-0">{label}
          <select className={field} value={filters[key]} onChange={e => set({ ...filters, [key]: e.target.value })}>
            <option value="">{key === "order" ? "Ordre initial" : "Sans restriction"}</option>
            {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>)}
      </div>
    </details>
    <p role="status">{visible.length ? "Demandes affichées · " + visible.length + " sur " + tickets.length : "Aucun résultat avec ces critères."}</p>
    {Object.values(filters).some(Boolean) && <button className="min-h-11 underline" onClick={() => {
      set(initial); search.current?.focus();
    }}>Réinitialiser la recherche</button>}
    {visible.map(ticket => <a key={ticket.id} href={`/portal/tickets/${ticket.id}`}
      className="block space-y-2 rounded-lg border bg-card p-4 [overflow-wrap:anywhere] hover:bg-accent focus-visible:ring-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs">{ticket.ticketNumber}</span>
        <TicketStatusBadge status={ticket.status} /><TicketPriorityBadge status={ticket.priority} />
      </div>
      <p className="font-medium">{ticket.subject}</p>
      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        <time dateTime={ticket.createdAt}>{new Date(ticket.createdAt).toLocaleDateString("fr-FR")}</time>
        <span>{TICKET_CATEGORY_LABELS[ticket.category]}</span>
        <span>{ticket._count.messages} message{ticket._count.messages > 1 ? "s" : ""}</span>
      </div>
    </a>)}
  </section>;
}
