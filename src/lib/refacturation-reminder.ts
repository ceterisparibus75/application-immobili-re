import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { EMAIL_PROOF_RESERVATION_SUBJECT, EMAIL_PROOF_RESERVATION_TTL_MS } from "@/lib/email-delivery-proof-filters";
import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, isInvoiceOverdue } from "@/lib/invoice-unpaid";
import { computeTenantBalanceContext } from "@/lib/tenant-balances";
import { toCents } from "@/lib/money-cents";
import { lockInvoices, PaymentConflictError } from "@/lib/payment-locks";

// Une preuve de rappel ne doit jamais remplacer la preuve d'envoi de la facture
// dans failedProofs. La référence est portée par entityId, pas par invoiceId.
export const REMINDER_ENTITY = "RefacturationReminder";
export type ReminderSnapshot = { email: string; cents: number; lastId: string | null; tenantId: string };

export function billingAddress(tenant: {
  societyId: string; deletedAt: Date | null; email: string | null; billingEmail: string | null;
}, societyId: string) {
  if (tenant.societyId !== societyId || tenant.deletedAt) return null;
  const email = tenant.billingEmail?.trim() || tenant.email?.trim();
  return z.string().email().safeParse(email).data ?? null;
}

export async function lastRefacturationReminder(
  societyId: string, invoiceId: string, db: Pick<Prisma.TransactionClient, "emailDeliveryProof"> = prisma,
) {
  return db.emailDeliveryProof.findFirst({
    where: {
      societyId, entityType: REMINDER_ENTITY, entityId: invoiceId,
      OR: [
        { subject: { not: EMAIL_PROOF_RESERVATION_SUBJECT } },
        { status: "SENDING", createdAt: { gt: new Date(Date.now() - EMAIL_PROOF_RESERVATION_TTL_MS) } },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, status: true, sentAt: true },
  });
}

export async function reserveRefacturationReminder(
  societyId: string, invoiceId: string, userId: string, expected: ReminderSnapshot,
) {
  return prisma.$transaction(async tx => {
    await lockInvoices(tx, [invoiceId]);
    const bill = await tx.invoice.findFirst({
      where: { id: invoiceId, societyId, invoiceType: "REFACTURATION", leaseId: null,
        sentAt: { not: null }, society: { isActive: true, isDemo: false } },
      select: {
        ...INVOICE_REMAINING_DUE_SELECT, tenantId: true, invoiceType: true, status: true, dueDate: true,
        updatedAt: true, invoiceNumber: true, society: { select: { name: true } },
        tenant: { select: { updatedAt: true, societyId: true, deletedAt: true, email: true, billingEmail: true,
          entityType: true, companyName: true, firstName: true, lastName: true, displayName: true } },
      },
    });
    const address = bill && billingAddress(bill.tenant, societyId);
    if (!bill?.invoiceNumber || !address || bill.tenantId !== expected.tenantId || address !== expected.email ||
        bill.status === "LITIGIEUX" || !isInvoiceOverdue(bill) ||
        toCents(invoiceRemainingDue(bill, { basis: "locataire" })) !== expected.cents) {
      throw new PaymentConflictError("La refacturation ou son destinataire a changé. Actualisez le dossier.");
    }
    const last = await lastRefacturationReminder(societyId, invoiceId, tx);
    if (last?.status === "SENDING" || last?.status === "COMPLAINED" || (last?.id ?? null) !== expected.lastId) {
      throw new PaymentConflictError("Vérifiez le dernier rappel avant un nouvel envoi.");
    }
    const { balances } = await computeTenantBalanceContext(societyId, [bill.tenantId], tx);
    if (toCents(balances.get(bill.tenantId) ?? 0) < expected.cents) {
      throw new PaymentConflictError("Vérifiez les crédits du locataire avant de relancer cette facture.");
    }
    const context = { societyId, sentById: userId, tenantId: bill.tenantId, entityType: REMINDER_ENTITY, entityId: invoiceId };
    const proof = await tx.emailDeliveryProof.create({
      data: { ...context, recipientEmail: address, subject: EMAIL_PROOF_RESERVATION_SUBJECT, status: "SENDING" },
      select: { id: true },
    });
    return { proofId: proof.id, context, address, bill, invoiceNumber: bill.invoiceNumber };
  });
}
