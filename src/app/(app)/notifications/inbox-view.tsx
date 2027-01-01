import type { Notification } from "@/generated/prisma/client";
import { compareNotificationsDesc, notificationUrgency } from "@/lib/notification-urgency";
import { toParisDayKey } from "@/lib/paris-date";
import { DEFAULT_NOTIFICATIONS_LIMIT } from "@/providers/notifications-provider";

export const labels: Record<Notification["type"], string> = {
  WORK_ITEM_ASSIGNED: "Affectation",
  BAIL_EXPIRING: "Bail",
  INVOICE_OVERDUE: "Facture",
  DIAGNOSTIC_EXPIRING: "Diagnostic",
  PAYMENT_RECEIVED: "Paiement",
  MAINTENANCE_COMPLETED: "Maintenance",
  DOCUMENT_SIGNED: "Signature",
  SEPA_PAYMENT_FAILED: "Rejet SEPA",
  SEPA_PAYMENT_CONFIRMED: "Confirmation SEPA",
  INSURANCE_EXPIRING: "Assurance",
  RENT_REVISION: "Révision de loyer",
  BANK_CONSENT_EXPIRING: "Consentement bancaire",
  DOCUMENT_RECEIVED: "Document reçu",
  WEBHOOK_DISABLED: "Connecteur désactivé",
  TICKET_CREATED: "Nouveau ticket",
  TICKET_REPLY: "Réponse à un ticket",
  TICKET_STATUS_CHANGED: "Statut de ticket",
};
const views = { all: "Toutes", unread: "Non lues", read: "Lues", urgent: "Urgences non lues" };
export const initial = { view: "all", text: "", type: "", link: "", from: "", to: "", oldest: false };
type Filters = typeof initial;
function normalize(s: string) {
  return s.toLocaleLowerCase("fr").normalize("NFD").replace(/\p{M}/gu, "").replace(/œ/g, "oe");
}

export function selectInbox(recent: Notification[], urgent: Notification[], filters: Filters) {
  const { view, type, link, from, to, oldest } = filters;
  const tokens = normalize(filters.text).trim().split(/\s+/).filter(Boolean);
  const invalid = Boolean(from && to && from > to);
  const narrowed = Boolean(view !== "all" || type || link || from || to || tokens.length);
  const source = view === "urgent"
    ? urgent.filter(n => !n.isRead && notificationUrgency(n.type) === "urgent")
      .sort(compareNotificationsDesc).slice(0, DEFAULT_NOTIFICATIONS_LIMIT)
    : recent;
  const rows = invalid ? [] : source.filter(n => {
    if ((view === "read" && !n.isRead) || (view === "unread" && n.isRead)) return false;
    if (type && n.type !== type) return false;
    if (link && (link === "with") !== Boolean(n.link)) return false;
    if (from || to) {
      const day = toParisDayKey(new Date(n.createdAt));
      if ((from && day < from) || (to && day > to)) return false;
    }
    if (!tokens.length) return true;
    const haystack = normalize([n.title, n.message, labels[n.type]].join(" "));
    return tokens.every(word => haystack.includes(word));
  });
  rows.sort(compareNotificationsDesc);
  if (oldest) rows.reverse();
  return { rows, narrowed, invalid, available: source.length };
}

const input = "h-11 w-full min-w-0 rounded-md border bg-background px-2";
export function InboxFilters({ filters, update, urgentCount }: {
  filters: Filters; update: (next: Filters) => void; urgentCount: number;
}) {
  const advanced = [filters.type, filters.link, filters.from, filters.to, filters.oldest].filter(Boolean).length;
  const patch = (change: Partial<Filters>) => update({ ...filters, ...change });
  return <section className="space-y-3 rounded-xl border bg-card p-4 text-sm" aria-label="Rechercher dans les notifications">
    <div className="flex flex-wrap gap-2">
      {Object.entries(views).map(([key, name]) =>
        <button type="button" key={key} aria-pressed={filters.view === key}
          onClick={() => patch({ view: key })}
          className="min-h-11 rounded-lg border px-3 hover:bg-muted aria-pressed:bg-primary aria-pressed:font-semibold aria-pressed:text-primary-foreground aria-pressed:ring-2 aria-pressed:ring-inset">
          {name}{key === "urgent" ? ` (${urgentCount})` : ""}
        </button>)}
    </div>
    <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
      <label className="grid min-w-0 gap-1">Rechercher
        <input type="search" autoComplete="off" maxLength={120} className={input} value={filters.text}
          placeholder="Titre, message ou catégorie" onChange={e => patch({ text: e.target.value })} />
      </label>
      {(filters.text || filters.view !== "all" || advanced > 0) &&
        <button className="min-h-10 text-left underline" type="button" onClick={() => update(initial)}>Réinitialiser la vue</button>}
    </div>
    <details>
      <summary className="cursor-pointer py-2 font-medium">
        Filtres et tri{advanced > 0 ? ` · ${advanced} critère${advanced > 1 ? "s" : ""} actif${advanced > 1 ? "s" : ""}` : ""}
      </summary>
      <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="grid min-w-0 gap-1">Catégorie
          <select className={input} value={filters.type} onChange={e => patch({ type: e.target.value })}>
            <option value="">Toutes les catégories</option>
            {Object.entries(labels).sort((a,b) => a[1].localeCompare(b[1], "fr")).map(([id, name]) =>
              <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1">Accès au dossier
          <select className={input} value={filters.link} onChange={e => patch({ link: e.target.value })}>
            <option value="">Avec ou sans lien</option>
            <option value="with">Avec lien</option>
            <option value="without">Sans lien</option>
          </select>
        </label>
        <label className="grid min-w-0 gap-1">Du (Paris)
          <input type="date" className={input} value={filters.from} onChange={e => patch({ from: e.target.value })} />
        </label>
        <label className="grid min-w-0 gap-1">Au inclus
          <input type="date" className={input} value={filters.to} onChange={e => patch({ to: e.target.value })} />
        </label>
        <label className="grid min-w-0 gap-1">Ordre
          <select className={input} value={filters.oldest ? "old" : "new"} onChange={e => patch({ oldest: e.target.value === "old" })}>
            <option value="new">Plus récentes en premier</option>
            <option value="old">Plus anciennes en premier</option>
          </select>
        </label>
      </div>
    </details>
  </section>;
}
