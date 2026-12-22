import { isManualReview } from "@/lib/charge-year";
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { startOfAccountingDay, startOfNextAccountingDay } from "./accounting-dates";
import { toParisDayKey } from "./paris-date";

export const mergeFields = {
  id: true, updatedAt: true, buildingId: true, categoryId: true, description: true, supplierName: true,
  amount: true, date: true, periodStart: true, periodEnd: true, isPaid: true, statementId: true,
  bankTransactionId: true, invoiceUrl: true, extraInvoiceUrls: true, mergedChargeIds: true,
  building: { select: { name: true, societyId: true } },
  category: { select: { name: true, nature: true, recoverableRate: true, societyId: true, buildingId: true } },
  supplierInvoice: { select: {
    id: true, societyId: true, updatedAt: true, invoiceNumber: true, status: true, storagePath: true,
    paymentStatus: true, paymentReference: true, paymentExecutedAt: true, bankJournalEntryId: true,
    journalEntryId: true, amountTTC: true, buildingId: true, currency: true,
  } },
} satisfies Prisma.ChargeSelect;
export type MergeRow = Prisma.ChargeGetPayload<{ select: typeof mergeFields }>;

export function evidence(row: MergeRow) {
  return [...new Set([row.invoiceUrl, ...row.extraInvoiceUrls, row.supplierInvoice?.storagePath].filter((v): v is string => !!v))];
}

export function sameExpense(a: MergeRow, b: MergeRow) {
  return a.id !== b.id && a.buildingId === b.buildingId && a.amount === b.amount &&
    toParisDayKey(a.date) === toParisDayKey(b.date) &&
    !evidence(a).some(url => url.startsWith("/documents?documentId=") && evidence(b).includes(url));
}

export async function reviewMerge(db: Prisma.TransactionClient, societyId: string, ids: string[]) {
  const rows = await db.charge.findMany({
    where: { societyId, id: { in: ids } }, select: mergeFields, orderBy: { id: "asc" },
  });
  const [a, b] = rows;
  if (rows.length !== 2 || !sameExpense(a, b) || !Number.isFinite(a.amount) || a.amount <= 0 ||
    rows.some(r => r.building.societyId !== societyId || r.category.societyId !== societyId ||
      (r.supplierInvoice && r.supplierInvoice.societyId !== societyId))) return null;

  const bill = a.supplierInvoice ?? b.supplierInvoice;
  const paid = a.isPaid || b.isPaid || bill?.status === "PAID" || bill?.paymentStatus === "CONFIRMED";
  const urls = [...new Set(rows.flatMap(evidence))];
  const reports = await db.chargeRegularization.findMany({
    where: { societyId,
      lease: { societyId, OR: [{ lot: { buildingId: a.buildingId } }, { leaseLots: { some: { lot: { buildingId: a.buildingId } } } }] },
      OR: rows.map(r => ({ periodStart: { lt: startOfNextAccountingDay(r.periodEnd) }, periodEnd: { gte: startOfAccountingDay(r.periodStart) } })),
    },
    select: { id: true, details: true, isFinalized: true, statementFileUrl: true, sourceStatementId: true, _count: { select: { deliveries: true } } },
    orderBy: { id: "asc" },
  });
  let blocked = "";
  if (a.bankTransactionId || b.bankTransactionId) blocked = "Une charge est directement rapprochée en banque. Vérifiez le lien avant toute fusion.";
  else if (a.statementId || b.statementId) blocked = "Une ligne provient d’un relevé de tiers. Corrigez le relevé source.";
  else if (a.supplierInvoice && b.supplierInvoice) blocked = "Deux factures fournisseurs sont liées. Vérifiez les deux écritures avec la comptabilité.";
  else if (bill && (bill.paymentStatus === "PENDING" || bill.paymentStatus === "SUBMITTED") && bill.status !== "PAID")
    blocked = "Un règlement est en cours. Attendez son rapprochement bancaire.";
  else if (bill && (bill.currency !== "EUR" || bill.amountTTC !== a.amount || (bill.buildingId && bill.buildingId !== a.buildingId)))
    blocked = "La facture fournisseur ne correspond plus au montant ou à l’immeuble.";
  else if (rows.every(r => r.periodStart > r.periodEnd || r.category.buildingId !== r.buildingId))
    blocked = "Corrigez la période ou la catégorie avant la fusion.";
  else if (reports.some(r => isManualReview(r.details) || r.isFinalized || r.statementFileUrl || r.sourceStatementId || r._count.deliveries))
    blocked = "Un décompte finalisé, transmis ou lié à un relevé couvre cette période. La fusion est bloquée.";
  const token = createHash("sha256").update(JSON.stringify([societyId, rows, reports])).digest("hex");
  return { rows, paid, urls, blocked, token, reports };
}
