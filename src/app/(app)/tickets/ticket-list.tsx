"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Clock, User } from "lucide-react";
import type { Ticket, TicketCategory } from "@/generated/prisma/client";
import { TICKET_STATUS_LABELS, TICKET_PRIORITY_LABELS } from "@/lib/labels/ticket-status";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { TicketPriorityBadge, TicketStatusBadge } from "@/components/ui/status-badge";

const CATEGORY_LABELS: Record<TicketCategory, string> = {
  MAINTENANCE: "Maintenance",
  PLOMBERIE: "Plomberie",
  ELECTRICITE: "Électricité",
  CHAUFFAGE: "Chauffage",
  NUISANCES: "Nuisances",
  PARTIES_COMMUNES: "Parties communes",
  DOCUMENT: "Document",
  FACTURATION: "Facturation",
  ASSURANCE: "Assurance",
  AUTRE: "Autre",
};

export type TicketRow = Pick<Ticket, "id" | "ticketNumber" | "subject" | "priority" | "status" | "category"> & {
  tenantName: string;
  messages: number;
  unassigned?: boolean;
  consecutive?: boolean;
  activeForTenant?: number;
  createdAt: number;
  resolvedAt?: number | null;
  closedAt?: number | null;
  createdLabel: string;
  lastMessage?: number | null;
  lastTenant: number | "ambiguous" | null;
};

const pageSize = 50;
const defaults = { focus: "", from: "", to: "", attention: "", query: "", status: "", priority: "", category: "", order: "" };
const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const active = (ticket: TicketRow) => ["OUVERT", "EN_COURS", "EN_ATTENTE"].includes(ticket.status);

const needsReview = (ticket: TicketRow) => active(ticket) && typeof ticket.lastTenant === "number";
const timestamp = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short",
});

const parisDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" });
const activity = (ticket: TicketRow) => ticket.lastMessage ?? ticket.createdAt;

function breakdown(tickets: TicketRow[], asOf?: number) {
  const groups = new Map<string, TicketRow[]>();
  function add(label: string, ticket: TicketRow) {
    const group = groups.get(label) ?? [];
    group.push(ticket);
    groups.set(label, group);
  }
  for (const ticket of tickets) {
    if (!active(ticket)) continue;
    add(CATEGORY_LABELS[ticket.category], ticket);
    if (ticket.priority === "URGENTE" && needsReview(ticket)) add("Retours urgents à vérifier", ticket);
    if (asOf !== undefined && ticket.createdAt <= asOf) {
      const days = (asOf - ticket.createdAt) / 86400000;
      add(days < 7 ? "Moins de 7 jours" : days < 30 ? "De 7 à moins de 30 jours" : "30 jours ou plus", ticket);
    }
  }
  return groups;
}

export function outcomes(rows: TicketRow[], now: number) {
  const waiting: TicketRow[] = [], direct: TicketRow[] = [];
  let elapsed = 0, count = 0;
  for (const ticket of rows) {
    const { createdAt, resolvedAt, closedAt, status } = ticket;
    if (status === "FERME") {
      if (closedAt == null || !(createdAt <= closedAt && closedAt <= now)) continue;
      if (resolvedAt == null) direct.push(ticket);
    } else if (status !== "RESOLU" || closedAt != null) continue;
    if (resolvedAt == null || !(createdAt <= resolvedAt && resolvedAt <= (closedAt ?? now))) continue;
    elapsed += resolvedAt - createdAt;
    count++;
    if (status === "RESOLU" && now - resolvedAt >= 7 * 86400000) waiting.push(ticket);
  }
  return { waiting, direct, count, hours: count ? Math.round(elapsed / count / 360000) / 10 : null };
}

const priorityRank = { URGENTE: 0, HAUTE: 1, NORMALE: 2, BASSE: 3 };

export function TicketList({ tickets, asOf }: { tickets: TicketRow[]; asOf?: number }) {
  const [filters, setFilters] = useState(defaults);
  const [limit, setLimit] = useState(pageSize);
  function change(patch: Partial<typeof defaults>) {
    setFilters(current => ({ ...current, focus: "", ...patch }));
    setLimit(pageSize);
  }
  const { rows, counts } = useMemo(() => {
    const counts = { active: 0, urgent: 0, waiting: 0, review: 0, simultaneous: 0, aged: 0 };
    const rows = tickets.map(ticket => {
      const aged = active(ticket) && typeof ticket.lastTenant === "number" &&
        asOf !== undefined && asOf - ticket.lastTenant >= 48 * 3600000;
      const simultaneous = active(ticket) && ticket.lastTenant === "ambiguous";
      if (aged) counts.aged++;
      if (simultaneous) counts.simultaneous++;
      if (active(ticket)) {
        counts.active++;
        if (needsReview(ticket)) counts.review++;
        if (ticket.priority === "URGENTE") counts.urgent++;
        if (ticket.status === "EN_ATTENTE") counts.waiting++;
      }
      const quiet = asOf !== undefined && asOf - activity(ticket) >= 7 * 86400000;
      return { ticket, aged, simultaneous, quiet, search: normalize([ticket.ticketNumber, ticket.subject, ticket.tenantName].join(" ")) };
    });
    return { rows, counts };
  }, [tickets, asOf]);
  const reversed = !!filters.to && filters.from > filters.to;
  const filtered = useMemo(() => {
    if (reversed) return [];
    const terms = normalize(filters.query).split(/\s+/).filter(Boolean);
    const list = rows.filter(({ ticket, search, aged, simultaneous, quiet }) =>
      (!filters.from || parisDay.format(ticket.createdAt) >= filters.from) &&
      (!filters.to || parisDay.format(ticket.createdAt) <= filters.to) &&
      (!filters.status || (filters.status === "ACTIVE" && active(ticket)) ||
        (filters.status === "AGED" && aged) || (filters.status === "TIED" && simultaneous) ||
        (filters.status === "REVIEW" && needsReview(ticket)) || ticket.status === filters.status) &&
      (!filters.attention || (active(ticket) && (
        (filters.attention === "quiet" && quiet) ||
        (filters.attention === "unassigned" && ticket.unassigned) ||
        (filters.attention === "consecutive" && ticket.consecutive) ||
        (filters.attention === "multiple" && (ticket.activeForTenant ?? 0) > 1)
      ))) &&
      (!filters.priority || ticket.priority === filters.priority) &&
      (!filters.category || ticket.category === filters.category) &&
      terms.every(term => search.includes(term))
    ).map(row => row.ticket);
    if (filters.order === "activity") {
      list.sort((a, b) => activity(b) - activity(a) || a.ticketNumber.localeCompare(b.ticketNumber));
    } else if (filters.order === "priority") {
      list.sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority] ||
        a.createdAt - b.createdAt || a.ticketNumber.localeCompare(b.ticketNumber));
    } else if (["REVIEW", "AGED"].includes(filters.status) && !filters.order) {
      list.sort((a, b) => Number(a.lastTenant) - Number(b.lastTenant) || a.ticketNumber.localeCompare(b.ticketNumber));
    } else if (filters.order) {
      const direction = filters.order === "oldest" ? 1 : -1;
      list.sort((a, b) => direction * (a.createdAt - b.createdAt) || a.ticketNumber.localeCompare(b.ticketNumber));
    }
    return list;
  }, [rows, filters, reversed]);
  const groups = useMemo(() => breakdown(filtered, asOf), [filtered, asOf]);
  const summary = useMemo(() => outcomes(filtered, asOf ?? NaN), [filtered, asOf]);
  const results = new Map([
    ["Résolus depuis au moins 7 jours", summary.waiting],
    ["Fermés sans date de résolution", summary.direct],
  ]);
  const matches = filters.focus ? groups.get(filters.focus) ?? results.get(filters.focus) ?? [] : filtered;
  const visible = matches.slice(0, limit);
  const field = "mt-1 block w-full min-w-0 rounded-md border bg-background p-2 text-sm";
  const menus = [
    ["status", "Statut", { ACTIVE: "À suivre", REVIEW: "Réponse à vérifier", AGED: "Retour depuis 48 h ou plus", TIED: "Échanges simultanés", ...TICKET_STATUS_LABELS }],
    ["attention", "Suivi des demandes actives", {
      quiet: "Sans message depuis 7 jours ou plus",
      unassigned: "Ticket sans gestionnaire", consecutive: "Deux messages du locataire de suite",
      multiple: "Plusieurs tickets actifs du même locataire",
    }],
    ["priority", "Priorité", TICKET_PRIORITY_LABELS],
    ["category", "Catégorie", CATEGORY_LABELS],
    ["order", "Tri", { activity: "Dernier échange le plus récent", priority: "Priorité puis ancienneté", oldest: "Création la plus ancienne", newest: "Création la plus récente" }],
  ] as const;

  return (
    <section aria-label="Suivi des tickets" className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {[
          { label: "À suivre", status: "ACTIVE", priority: "", count: counts.active },
          { label: "Urgences à suivre", status: "ACTIVE", priority: "URGENTE", count: counts.urgent },
          { label: "Réponse à vérifier", status: "REVIEW", priority: "", count: counts.review },
          { label: "Retour depuis 48 h ou plus", status: "AGED", priority: "", count: counts.aged },
          { label: "Échanges simultanés", status: "TIED", priority: "", count: counts.simultaneous },
          { label: "En attente", status: "EN_ATTENTE", priority: "", count: counts.waiting },
        ].map(({ label, status, priority, count }) => (
          <Button type="button" key={label} variant="outline"
            onClick={() => change({ ...defaults, status, priority })}>{label} · {count}</Button>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">Ces raccourcis remplacent les filtres. « À suivre » inclut les tickets ouverts, en cours et en attente.</p>
      {(filters.attention === "quiet" || filters.order === "activity") && <p>Dernier message de chaque fil ou création en l’absence de message.
        Le seuil de sept jours correspond à 168 heures au chargement, week-ends compris.</p>}
      {filters.attention === "unassigned" && <p>Seule l’affectation du ticket est vérifiée. La tâche dans « À traiter » peut déjà être attribuée.</p>}
      {filters.attention === "consecutive" && <p>Les deux derniers messages viennent du locataire à des instants distincts. Vérifiez si le second complète le premier.</p>}
      {filters.attention === "multiple" && <p>Le nombre de demandes actives du locataire couvre toute la société, avant filtrage. Vérifiez les sujets avant tout rapprochement.</p>}
      {filters.status === "TIED" && <p>Les deux derniers messages ont la même heure précise. Ouvrez le fil pour vérifier qui doit répondre.</p>}
      {filters.status === "AGED" && asOf !== undefined && <p>Seuil indicatif de 48 heures écoulées au {timestamp.format(asOf)}. Actualisez pour recalculer.</p>}
      {["REVIEW", "AGED"].includes(filters.status) && <p className="text-sm">Le dernier message vient du locataire.
        Vérifiez si une réponse est nécessaire. Les échanges hors application ne sont pas pris en compte.
        Un nouveau message du locataire peut ramener un ticket en cours dans « À traiter » après actualisation.</p>}
      <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <label className="sm:col-span-2 lg:col-span-4">Numéro, sujet ou locataire
          <input type="search" autoComplete="off" className={field} value={filters.query}
            onChange={event => change({ query: event.target.value })} /></label>
        <label>Créé à partir du
          <input type="date" className={field} value={filters.from} onChange={event => change({ from: event.target.value })} />
        </label>
        <label>Créé jusqu’au
          <input type="date" className={field} value={filters.to} onChange={event => change({ to: event.target.value })} />
        </label>
        {menus.map(([key, label, options]) => (
          <label key={key} className="min-w-0">{label}
            <select className={field} value={filters[key]} onChange={event => change({ [key]: event.target.value })}>
              <option value="">{key === "order" ? (["REVIEW", "AGED"].includes(filters.status) ? "Message le plus ancien" : "Ordre initial") : key === "status" ? "Tous" : "Toutes"}</option>
              {Object.entries(options).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
        ))}
      </div>
      {groups.size > 0 && <details className="rounded-lg border p-3 text-sm">
        <summary className="cursor-pointer font-medium">Synthèse des tickets actifs de la sélection</summary>
        <p className="my-2">Choisissez une catégorie, une ancienneté depuis la création ou les urgences dont le dernier message vient du locataire.
          Chaque groupe porte sur tous les résultats filtrés. Un ticket peut figurer dans plusieurs groupes.</p>
        <div className="flex flex-wrap gap-2">
          {[...groups].sort(([a], [b]) => a.localeCompare(b, "fr")).map(([label, items]) =>
            <Button type="button" key={label} variant={filters.focus === label ? "default" : "outline"}
              aria-pressed={filters.focus === label} onClick={() => change({ focus: filters.focus === label ? "" : label })}>
              {label} · {items.length}
            </Button>)}
        </div>
      </details>}
      {(summary.count > 0 || summary.direct.length > 0) && <details className="rounded-lg border p-3 text-sm">
        <summary className="cursor-pointer font-medium">Résolutions et clôtures de la sélection</summary>
        {summary.hours !== null && <p>Délai moyen de création à résolution · {summary.hours.toLocaleString("fr-FR")} h
          sur {summary.count} ticket(s) résolus ou fermés avec dates cohérentes.</p>}
        <p>Les groupes portent sur toute la sélection filtrée. Le seuil de 168 heures est indicatif.
          Une fermeture directe peut être normale.</p>
        <div className="flex flex-wrap gap-2">
          {[...results].map(([label, items]) => items.length > 0 && <Button key={label} type="button"
            className="h-auto whitespace-normal" variant="outline" aria-pressed={filters.focus === label}
            onClick={() => change({ focus: filters.focus === label ? "" : label })}>{label} · {items.length}</Button>)}
        </div>
      </details>}
      {filters.focus && <button className="text-sm underline" type="button" onClick={() => change({ focus: "" })}>
        Quitter le groupe « {filters.focus} »</button>}
      {reversed && <p role="alert">La fin de période doit suivre ou égaler la date de début.</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p role="status">{matches.length ? `${visible.length} sur ${matches.length} résultat${matches.length > 1 ? "s" : ""}` : "Aucun ticket ne correspond aux filtres."}</p>
        <Button type="button" variant="ghost" onClick={() => change(defaults)}>Effacer les filtres</Button>
      </div>
      <div className="space-y-3">
        {visible.map((ticket) => (
          <Link key={ticket.id} className="block" href={`/tickets/${ticket.id}`}>
            <Card className="hover:bg-accent/50 transition-colors cursor-pointer">
              <CardContent className="py-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-mono text-muted-foreground">
                        {ticket.ticketNumber}
                      </span>
                      <TicketStatusBadge status={ticket.status} className="text-xs" />
                      <TicketPriorityBadge status={ticket.priority} className="text-xs" />
                      <Badge variant="outline" className="text-xs">
                        {CATEGORY_LABELS[ticket.category] ?? ticket.category}
                      </Badge>
                    </div>
                    {active(ticket) && typeof ticket.lastTenant === "number" &&
                      <p className="text-sm font-medium">Dernier message du locataire · {timestamp.format(ticket.lastTenant)}</p>}
                    {active(ticket) && ticket.lastTenant === "ambiguous" &&
                      <p className="text-sm">Messages simultanés · vérifier le fil</p>}
                    {(filters.attention === "quiet" || filters.order === "activity") &&
                      typeof ticket.lastTenant !== "number" && <p className="text-sm">
                        {ticket.lastMessage == null ? "Création sans échange" : "Dernier message"} · {timestamp.format(activity(ticket))}
                      </p>}
                    {filters.attention === "multiple" &&
                      <p className="text-sm">{ticket.activeForTenant} tickets actifs pour ce locataire</p>}
                    <p className="font-medium truncate">{ticket.subject}</p>
                    <div className="flex items-center flex-wrap gap-3 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <User className="h-3 w-3" />
                        {ticket.tenantName}
                      </span>
                      <span className="flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {ticket.createdLabel}
                      </span>
                      <span>
                        {ticket.messages} message{ticket.messages > 1 ? "s" : ""}
                      </span>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
      {visible.length < matches.length && (
        <Button type="button" variant="outline" onClick={() => setLimit(n => n + pageSize)}>Afficher la suite</Button>
      )}
    </section>
  );
}
