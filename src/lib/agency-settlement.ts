// Création du règlement « encaissé par l'agence » sur une facture en gestion
// de tiers soldée par le net de l'agence — module serveur interne, appelé
// dans la transaction qui enregistre le règlement du net (relevé de gestion,
// rapprochement d'une facture, ventilation, passe automatique, saisie
// manuelle `recordPayment`). Règle : `src/lib/agency-payment.ts`.

import type { Prisma } from "@/generated/prisma/client";
import { createAgencyShareJournalEntry } from "@/lib/accounting-automation";
import { AGENCY_PAYMENT_METHOD, agencyRetainedAmount, toCents } from "@/lib/agency-payment";
import { lockInvoices } from "@/lib/payment-locks";

type SettlementClient = Prisma.TransactionClient;

/**
 * Facture en gestion de tiers dont les règlements du net (hors règlement
 * agence) atteignent le net attendu (`expectedNetAmount`) : crée, une seule
 * fois, le règlement agence de la part gardée (TTC − avoirs − net reçu).
 * Idempotent : rien si la facture n'est pas en gestion de tiers, n'a pas de
 * net attendu, n'est pas soldée par le net ou porte déjà un règlement agence.
 * Avec le règlement agence, et dans la même transaction, l'écriture des
 * honoraires (622, 44566 si la TVA est récupérable, contre 411 :
 * `createAgencyShareJournalEntry`) — décision « Honoraires à la fin » : les
 * honoraires sont passés une seule fois, quand la facture est soldée, jamais
 * par les écritures de banque. Lève NoOpenFiscalYearError sans exercice ouvert
 * à la date du règlement. Renvoie l'identifiant du règlement créé, ou null.
 */
export async function settleAgencyShare(
  tx: SettlementClient,
  societyId: string,
  invoiceId: string,
  paidAt: Date,
): Promise<string | null> {
  // Verrou de la facture (ordre des encaissements : transaction bancaire, puis
  // factures) : deux règlements simultanés ne créent qu'un règlement agence.
  await lockInvoices(tx, [invoiceId]);
  const invoice = await tx.invoice.findFirst({
    where: { id: invoiceId, societyId },
    select: {
      id: true,
      invoiceType: true,
      totalTTC: true,
      isThirdPartyManaged: true,
      expectedNetAmount: true,
      payments: { select: { amount: true, collectedByAgency: true, reference: true } },
      creditNotes: { where: { status: { notIn: ["BROUILLON", "ANNULEE"] } }, select: { totalTTC: true } },
    },
  });
  if (!invoice || !invoice.isThirdPartyManaged || typeof invoice.expectedNetAmount !== "number") return null;
  if (invoice.invoiceType === "AVOIR" || invoice.invoiceType === "QUITTANCE") return null;
  const payments = invoice.payments ?? [];
  if (payments.some((p) => p.collectedByAgency)) return null;
  const netCents = payments.reduce((s, p) => s + toCents(p.amount ?? 0), 0);
  const creditedCents = (invoice.creditNotes ?? []).reduce(
    (s, cn) => s + (cn.totalTTC < 0 ? -toCents(cn.totalTTC) : 0),
    0,
  );
  // Objectif du net déduit des avoirs émis, comme le statut de la facture
  // (`invoiceOutstanding`, objectif bailleur) : facture soldée par le net.
  if (netCents < toCents(invoice.expectedNetAmount) - creditedCents - 1) return null;
  const amount = agencyRetainedAmount((toCents(invoice.totalTTC) - creditedCents) / 100, netCents / 100);
  if (amount <= 0) return null;
  const reference = payments.find((p) => p.reference)?.reference ?? null;
  const created = await tx.payment.create({
    data: {
      invoiceId: invoice.id,
      amount,
      paidAt,
      method: AGENCY_PAYMENT_METHOD,
      reference,
      collectedByAgency: true,
    },
    select: { id: true },
  });
  await createAgencyShareJournalEntry(tx, societyId, created.id);
  return created.id;
}
