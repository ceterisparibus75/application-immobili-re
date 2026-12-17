import { prisma } from "@/lib/prisma";
import {
  invoiceSelect,
  paymentSelect,
  serializeInvoice,
  serializePayment,
  serializeTerminatedLease,
  terminatedLeaseSelect,
} from "@/lib/public-api/serializers";
import { emitWebhookEvents } from "./delivery";

/**
 * Événements métier de l'API publique (facturation, encaissements, résiliation).
 *
 * Règles communes :
 * - appel APRÈS la transaction métier réussie, jamais dedans (un rollback
 *   n'annonce rien) ;
 * - un événement par TRANSITION réelle, constatée sous le verrou de la
 *   transaction (statut précédent relu) : pas de doublon sur un nouvel essai ;
 * - ressources relues filtrées par `societyId` (anti-IDOR) et sérialisées en
 *   liste blanche (format des réponses de l'API) ;
 * - jamais bloquant (`emitWebhookEvents` ne lève pas d'exception), société de
 *   démonstration exclue.
 *
 * Périmètre :
 * - `invoice.created` : facture émise = validée et numérotée (brouillon validé,
 *   un par un ou en lot ; facture créée directement émise, ex. compte rendu de
 *   gestion). Les brouillons n'émettent rien ; les quittances (reçus) non plus.
 * - `invoice.paid` : passage au statut PAYE (règlement, rapprochement, paiement
 *   en ligne, prélèvement SEPA, avoir qui solde la facture). Ni avoirs ni quittances.
 * - `invoice.overdue` : passage au statut EN_RETARD (tâche des relances, rejet
 *   d'un prélèvement après l'échéance). Ni avoirs ni quittances.
 * - `payment.received` : règlement positif enregistré (saisie, rapprochement
 *   bancaire, ventilation d'un virement, décompte d'agence, compte rendu de
 *   gestion, Stripe, GoCardless). Un rapprochement d'un règlement DÉJÀ saisi
 *   n'émet rien (il a été annoncé à sa saisie) ; une annulation de prélèvement
 *   (montant négatif) non plus.
 * - `lease.terminated` : résiliation effective (sortie du locataire du jour ou
 *   passée, ou sortie programmée atteinte par la tâche quotidienne).
 */

export type InvoiceWebhookEvent = "invoice.created" | "invoice.paid" | "invoice.overdue";

/** Types de facture exclus de chaque événement de facture. */
const EXCLUDED_INVOICE_TYPES: Record<InvoiceWebhookEvent, ("QUITTANCE" | "AVOIR")[]> = {
  "invoice.created": ["QUITTANCE"],
  "invoice.paid": ["QUITTANCE", "AVOIR"],
  "invoice.overdue": ["QUITTANCE", "AVOIR"],
};

function unique(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

export async function emitInvoiceEvents(
  societyId: string,
  event: InvoiceWebhookEvent,
  invoiceIds: Array<string | null | undefined>
): Promise<void> {
  const ids = unique(invoiceIds);
  if (ids.length === 0) return;
  await emitWebhookEvents(societyId, event, async () => {
    const rows = await prisma.invoice.findMany({
      where: { id: { in: ids }, societyId, invoiceType: { notIn: EXCLUDED_INVOICE_TYPES[event] } },
      select: invoiceSelect,
      orderBy: { id: "asc" },
    });
    return rows.map(serializeInvoice);
  });
}

export async function emitPaymentsReceived(societyId: string, paymentIds: Array<string | null | undefined>): Promise<void> {
  const ids = unique(paymentIds);
  if (ids.length === 0) return;
  await emitWebhookEvents(societyId, "payment.received", async () => {
    const rows = await prisma.payment.findMany({
      // La part retenue par une agence n'est pas un règlement reçu.
      where: { id: { in: ids }, amount: { gt: 0 }, collectedByAgency: false, invoice: { societyId } },
      select: paymentSelect,
      orderBy: { id: "asc" },
    });
    return rows.map(serializePayment);
  });
}

export async function emitLeasesTerminated(societyId: string, leaseIds: Array<string | null | undefined>): Promise<void> {
  const ids = unique(leaseIds);
  if (ids.length === 0) return;
  await emitWebhookEvents(societyId, "lease.terminated", async () => {
    const rows = await prisma.lease.findMany({
      where: { id: { in: ids }, societyId, status: "RESILIE" },
      select: terminatedLeaseSelect,
      orderBy: { id: "asc" },
    });
    return rows.map(serializeTerminatedLease);
  });
}

/**
 * Règlements enregistrés et factures qu'ils ont soldées (statut précédent
 * différent de PAYE), annoncés dans cet ordre : `payment.received` puis
 * `invoice.paid`.
 */
export async function emitPaymentOutcome(
  societyId: string,
  outcome: { paymentIds: Array<string | null | undefined>; paidInvoiceIds?: Array<string | null | undefined> }
): Promise<void> {
  await emitPaymentsReceived(societyId, outcome.paymentIds);
  await emitInvoiceEvents(societyId, "invoice.paid", outcome.paidInvoiceIds ?? []);
}

/** Vrai si la facture vient de passer au statut PAYE (transition réelle). */
export function becamePaid(previousStatus: string | null | undefined, newStatus: string | null | undefined): boolean {
  return newStatus === "PAYE" && previousStatus !== "PAYE";
}

/** Groupe des identifiants par société (tâches planifiées multi-sociétés). */
export function groupIdsBySociety<T extends { id: string; societyId: string }>(rows: T[]): Map<string, string[]> {
  const bySociety = new Map<string, string[]>();
  for (const row of rows) {
    const list = bySociety.get(row.societyId) ?? [];
    list.push(row.id);
    bySociety.set(row.societyId, list);
  }
  return bySociety;
}
