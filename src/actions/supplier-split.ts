"use server";

import { startOfAccountingDay, startOfNextAccountingDay } from "@/lib/accounting-dates";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getOptionalSocietyActionContext, requireSocietyActionContext } from "@/lib/action-society";
import { lockDraftJournalEntries } from "@/lib/accounting-period";
import { splitBalance, supplierEntry } from "@/lib/supplier-split";
import { toCents } from "@/lib/money-cents";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

const schema = z.object({
  transactionId: z.string().min(1), bankAccountId: z.string().min(1),
  entryId: z.string().min(1), entryVersion: z.string(),
  amount: z.number().negative(), label: z.string(), date: z.string(),
  invoices: z.array(z.object({ id: z.string().min(1), version: z.string() })).min(1).max(50),
  extras: z.array(z.object({ label: z.string().trim().min(3).max(100), amount: z.string().max(15) })).max(20),
  proof: z.string().trim().min(4).max(200),
});

const entrySelect = {
  id: true, label: true, entryDate: true, updatedAt: true,
  lines: { select: { debit: true, credit: true, account: { select: { code: true, label: true } } } },
} as const;

function available(societyId: string, day: Date) {
  const entryDate = { gte: startOfAccountingDay(day), lt: startOfNextAccountingDay(day) };
  return { societyId, entryDate, journalType: "BQUE", status: "BROUILLON", isValidated: false,
    bankTransaction: null, fiscalYear: { societyId, isClosed: false } } as const;
}

export async function supplierEntries(societyId: string, transactionId: string) {
  if (!await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" })) return [];
  const bank = await prisma.bankTransaction.findFirst({
    where: { id: transactionId, bankAccount: { societyId }, amount: { lt: 0 },
      isReconciled: false, journalEntryId: null, reconciliations: { none: {} } },
    select: { amount: true, transactionDate: true },
  });
  if (!bank) return [];
  const entries = await prisma.journalEntry.findMany({
    where: { ...available(societyId, bank.transactionDate),
      lines: { some: { credit: -bank.amount, account: { code: { startsWith: "512" } } } } },
    select: entrySelect,
  });
  if (!entries.length) return [];
  const linked = await prisma.supplierInvoice.findMany({
    where: { societyId, bankJournalEntryId: { in: entries.map(e => e.id) } },
    select: { bankJournalEntryId: true },
  });
  const used = new Set(linked.map(i => i.bankJournalEntryId));
  return entries.flatMap(e => {
    if (used.has(e.id)) return [];
    const info = supplierEntry(e.lines);
    return info ? [{ id: e.id, label: e.label, version: e.updatedAt.toISOString(), ...info }] : [];
  });
}

class Conflict extends Error {}

export async function reconcileSupplierSplit(societyId: string, input: z.input<typeof schema>) {
  const { userId } = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { error: "Vérifiez les lignes et la référence du justificatif." };
  const { transactionId, bankAccountId, entryId, invoices, extras, proof, amount, date, label, entryVersion } = parsed.data;
  const ids = invoices.map(i => i.id);
  if (new Set(ids).size !== ids.length) return { error: "Une facture est sélectionnée deux fois." };
  try {
    await prisma.$transaction(async tx => {
      const bank = await tx.bankTransaction.findFirst({
        where: { id: transactionId, bankAccountId, bankAccount: { societyId }, amount, label,
          isReconciled: false, journalEntryId: null, reconciliations: { none: {} } },
      });
      if (!bank || bank.transactionDate.toISOString() !== date) throw new Conflict("Débit modifié ou déjà affecté.");
      await lockDraftJournalEntries(tx, societyId, [entryId], "modifier");
      const entry = await tx.journalEntry.findFirst({
        where: { id: entryId, ...available(societyId, bank.transactionDate) }, select: entrySelect,
      });
      if (!entry || entry.updatedAt.toISOString() !== entryVersion ||
          supplierEntry(entry.lines)?.cents !== -toCents(amount) ||
          await tx.supplierInvoice.count({ where: { societyId, bankJournalEntryId: entryId } })) {
        throw new Conflict("Écriture bancaire modifiée, incompatible ou déjà utilisée.");
      }
      const bills = await tx.supplierInvoice.findMany({
        where: { societyId, id: { in: ids }, status: "VALIDATED", currency: "EUR", bankJournalEntryId: null,
          paymentStatus: null, paymentScheduledAt: null, paymentExecutedAt: null, qontoTransferId: null,
          sepaXmlStoragePath: null, OR: [{ bankAccountId: null }, { bankAccountId }] },
        select: { id: true, updatedAt: true, amountTTC: true, chargeId: true, supplierName: true, paymentReference: true },
        orderBy: { id: "asc" },
      });
      if (bills.length !== ids.length || bills.some(b => !invoices.some(i => i.id === b.id && i.version === b.updatedAt.toISOString()))
        || new Set(bills.map(b => b.supplierName?.trim().toLowerCase())).size !== 1 || !bills[0]?.supplierName?.trim()
        || !splitBalance(amount, bills.map(b => b.amountTTC ?? 0), extras).valid) {
        throw new Conflict("Vérifiez le fournisseur, les factures, les paiements en cours et le total.");
      }
      const claimed = await tx.bankTransaction.updateMany({
        where: { id: transactionId, bankAccountId, isReconciled: false, journalEntryId: null, reconciliations: { none: {} } },
        data: { isReconciled: true, journalEntryId: entryId },
      });
      if (claimed.count !== 1) throw new Conflict("Ce débit est déjà affecté.");
      const note = [proof, ...extras.map(e => e.label + " (" + e.amount + " €)")].join(" · ");
      for (const bill of bills) {
        const updated = await tx.supplierInvoice.updateMany({
          where: { id: bill.id, societyId, updatedAt: bill.updatedAt, status: "VALIDATED", bankJournalEntryId: null, paymentStatus: null },
          data: { status: "PAID", paymentStatus: "CONFIRMED", paymentExecutedAt: bank.transactionDate,
            paymentReference: [bill.paymentReference, bank.reference, note].filter(Boolean).join(" · "),
            bankAccountId, bankJournalEntryId: entryId },
        });
        if (updated.count !== 1) throw new Conflict("Une facture a changé.");
        if (bill.chargeId) {
          const paid = await tx.charge.updateMany({
            where: { id: bill.chargeId, societyId, isPaid: false, amount: bill.amountTTC! }, data: { isPaid: true },
          });
          if (paid.count !== 1) throw new Conflict("Charge déjà réglée ou montant différent.");
        }
      }
      const entities = [["BankTransaction", transactionId], ...bills.flatMap(b =>
        [["SupplierInvoice", b.id], ...(b.chargeId ? [["Charge", b.chargeId]] : [])])];
      await tx.auditLog.createMany({ data: entities.map(([entity, entityId]) => ({
        societyId, userId, entity, entityId, action: "UPDATE" as const,
        details: { action: "reconcile_supplier_split", transactionId, journalEntryId: entryId, amount,
          proof, extras, invoices: bills.map(b => ({ id: b.id, amount: b.amountTTC })) },
      })) });
    }, { isolationLevel: "Serializable", maxWait: 10000, timeout: 30000 });
  } catch (error) {
    if (error instanceof Conflict) return { error: error.message };
    console.error("[reconcileSupplierSplit]", error);
    return { error: "Rapprochement impossible. Actualisez les données et vérifiez l’exercice." };
  }
  for (const path of ["/banque", "/charges", "/banque/factures-fournisseurs", "/banque/" + bankAccountId,
    "/banque/" + bankAccountId + "/rapprochement"]) revalidatePath(path);
  revalidateSocietyAnalytics(societyId);
  return { error: null };
}
