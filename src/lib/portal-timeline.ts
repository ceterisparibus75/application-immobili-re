import { TICKET_STATUS_LABELS, TICKET_STATUS_TONES } from "@/lib/labels/ticket-status";
import { invoiceCreditedAmount, invoiceExpectedAmount } from "@/lib/invoice-outstanding";
import { UNPAID_EPSILON } from "@/lib/invoice-unpaid";
import { isPortalInvoiceOverdue, portalInvoiceRemainingDue } from "@/lib/portal-amount-due";
import { PORTAL_INVOICE_TYPE_LABELS } from "@/lib/portal-invoices";
import type { StatusTone } from "@/lib/labels/status-tone";

/**
 * Chronologie « Activité récente » du tableau de bord du portail (A222, A223 — 17/12/2026).
 *
 * - Documents : prédicat commun `portalVisibleInvoiceWhere` (jamais de brouillon) ;
 *   un document annulé apparaît « Annulé » (jamais « OK »), un avoir « Avoir ».
 * - Paiements : un événement par `Payment`, daté du paiement réel (`paidAt`), jamais
 *   de l'émission de la facture ; un paiement qui laisse un reste dû est un
 *   « Paiement partiel » avec son montant et le reste dû après ce paiement.
 * - Tickets : libellés et tons uniques des tickets (`ticket-status.ts`) — un ticket
 *   FERMÉ est « Fermé », sans alerte.
 * Module pur : la route `GET /api/portal/timeline` charge les données.
 */

export type PortalTimelineTone = StatusTone;

export interface PortalTimelineEvent {
  id: string;
  type: "lease_start" | "payment" | "invoice" | "credit_note" | "cancelled" | "ticket";
  title: string;
  description?: string;
  date: string;
  tone: PortalTimelineTone;
  /** Texte du badge d'état. */
  statusLabel: string;
}

type TimelineInvoice = {
  id: string;
  invoiceNumber: string | null;
  invoiceType: string;
  status: string;
  totalTTC: number;
  issueDate: Date;
  dueDate: Date | null;
  isThirdPartyManaged?: boolean | null;
  expectedNetAmount?: number | null;
  payments: Array<{ id: string; amount: number; paidAt: Date; collectedByAgency?: boolean | null }>;
  creditNotes?: Array<{ totalTTC: number; status?: string | null; invoiceType?: string | null }> | null;
};

type TimelineInput = {
  leases: Array<{ id: string; startDate: Date; lot: { number: string; building: { name: string } } }>;
  invoices: TimelineInvoice[];
  tickets: Array<{ id: string; subject: string; status: string; createdAt: Date }>;
  /** Début de la fenêtre : documents émis et paiements reçus depuis cette date. */
  since: Date;
  now?: Date;
  limit?: number;
};

const euros = (amount: number) =>
  new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(amount);

const round2 = (n: number) => Math.round(n * 100) / 100;

function invoiceLabel(inv: TimelineInvoice): string {
  const type = PORTAL_INVOICE_TYPE_LABELS[inv.invoiceType] ?? "Facture";
  return inv.invoiceNumber ? `${type} ${inv.invoiceNumber}` : type;
}

function documentEvent(inv: TimelineInvoice, now: Date): PortalTimelineEvent {
  const base = { id: `invoice-${inv.id}`, date: inv.issueDate.toISOString() };
  const label = invoiceLabel(inv);
  if (inv.status === "ANNULEE") {
    return { ...base, type: "cancelled", title: `${label} — annulé`, tone: "neutral", statusLabel: "Annulé" };
  }
  if (inv.invoiceType === "AVOIR") {
    return {
      ...base,
      type: "credit_note",
      title: `${label} — ${euros(-Math.abs(inv.totalTTC))}`,
      description: "Montant déduit de vos factures",
      tone: "info",
      statusLabel: "Avoir",
    };
  }
  if (inv.invoiceType === "QUITTANCE") {
    return { ...base, type: "invoice", title: `${label} — ${euros(inv.totalTTC)}`, tone: "success", statusLabel: "Quittance" };
  }
  const remaining = portalInvoiceRemainingDue(inv);
  const title = `${label} — ${euros(inv.totalTTC)}`;
  if (remaining <= 0) {
    const settled = inv.status === "PAYE" || inv.status === "PARTIELLEMENT_PAYE" || inv.payments.length > 0 || (inv.creditNotes ?? []).length > 0;
    if (inv.status === "LITIGIEUX") return { ...base, type: "invoice", title, tone: "warning", statusLabel: "En litige" };
    if (inv.status === "IRRECOUVRABLE") return { ...base, type: "invoice", title, tone: "neutral", statusLabel: "Classée" };
    return settled
      ? { ...base, type: "invoice", title, tone: "success", statusLabel: "Réglée" }
      : { ...base, type: "invoice", title, tone: "info", statusLabel: "Émise" };
  }
  const overdue = isPortalInvoiceOverdue({ dueDate: inv.dueDate, remainingDue: remaining }, now);
  return {
    ...base,
    type: "invoice",
    title,
    description: overdue
      ? `Échéance dépassée — reste dû ${euros(remaining)}`
      : `Reste dû ${euros(remaining)}${inv.dueDate ? ` — échéance le ${inv.dueDate.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}` : ""}`,
    tone: overdue ? "danger" : "warning",
    statusLabel: overdue ? "En retard" : "À régler",
  };
}

/** Événements de paiement d'une facture, datés du paiement, partiel ou complet selon le reste dû après lui. */
function paymentEvents(inv: TimelineInvoice, since: Date): PortalTimelineEvent[] {
  if (inv.invoiceType === "AVOIR" || inv.invoiceType === "QUITTANCE") return [];
  const due = round2(invoiceExpectedAmount(inv, "locataire") - invoiceCreditedAmount(inv));
  const ordered = [...inv.payments].sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime() || a.id.localeCompare(b.id));
  let paid = 0;
  const events: PortalTimelineEvent[] = [];
  for (const payment of ordered) {
    paid = round2(paid + payment.amount);
    if (payment.paidAt.getTime() < since.getTime()) continue;
    const remaining = Math.max(0, round2(due - paid));
    const partial = remaining > UNPAID_EPSILON;
    events.push({
      id: `payment-${payment.id}`,
      type: "payment",
      // Part du loyer encaissée par l'agence de gestion (honoraires) : distinguée du virement.
      title: `${payment.collectedByAgency ? "Réglé auprès de l'agence de gestion" : partial ? "Paiement partiel" : "Paiement reçu"} — ${invoiceLabel(inv)} — ${euros(payment.amount)}`,
      description: partial ? `Reste dû après ce paiement : ${euros(remaining)}` : undefined,
      date: payment.paidAt.toISOString(),
      tone: partial ? "warning" : "success",
      statusLabel: partial ? "Partiel" : "Reçu",
    });
  }
  return events;
}

const TICKET_DESCRIPTIONS: Record<string, string> = {
  OUVERT: "En attente de prise en charge",
  EN_COURS: "En cours de traitement",
  EN_ATTENTE: "En attente d'une réponse",
  RESOLU: "Résolue",
  FERME: "Clôturée",
};

function ticketEvent(ticket: TimelineInput["tickets"][number]): PortalTimelineEvent {
  const status = ticket.status as keyof typeof TICKET_STATUS_LABELS;
  return {
    id: `ticket-${ticket.id}`,
    type: "ticket",
    title: `Demande : ${ticket.subject}`,
    description: TICKET_DESCRIPTIONS[ticket.status],
    date: ticket.createdAt.toISOString(),
    tone: TICKET_STATUS_TONES[status] ?? "neutral",
    statusLabel: TICKET_STATUS_LABELS[status] ?? ticket.status,
  };
}

export function buildPortalTimeline(input: TimelineInput): PortalTimelineEvent[] {
  const now = input.now ?? new Date();
  const events: PortalTimelineEvent[] = [];
  for (const lease of input.leases) {
    events.push({
      id: `lease-start-${lease.id}`,
      type: "lease_start",
      title: `Début du bail — ${lease.lot.building.name}, Lot ${lease.lot.number}`,
      date: lease.startDate.toISOString(),
      tone: "success",
      statusLabel: "Bail",
    });
  }
  for (const inv of input.invoices) {
    // Ceinture : un brouillon n'est jamais montré, même si l'appelant l'a chargé.
    if (inv.status === "BROUILLON") continue;
    // Une facture plus ancienne peut être chargée pour un paiement récent : seul le paiement s'affiche.
    if (inv.issueDate.getTime() >= input.since.getTime()) events.push(documentEvent(inv, now));
    events.push(...paymentEvents(inv, input.since));
  }
  for (const ticket of input.tickets) events.push(ticketEvent(ticket));
  events.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  return events.slice(0, input.limit ?? 25);
}
