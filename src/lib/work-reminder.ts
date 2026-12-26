import { prisma } from "@/lib/prisma";
import { lockInvoices, PaymentConflictError } from "@/lib/payment-locks";
import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, isInvoiceOverdue } from "@/lib/invoice-unpaid";
import { computeTenantBalanceContext } from "@/lib/tenant-balances";
import { toCents } from "@/lib/money-cents";
import type { Prisma } from "@/generated/prisma/client";

export function latestSentReminder(societyId: string, invoiceId: string, db: Pick<Prisma.TransactionClient, "reminder"> = prisma) {
  return db.reminder.findFirst({
    where: { lease: { societyId }, invoiceIds: { has: invoiceId }, isSent: true },
    orderBy: [{ sentAt: "desc" }, { id: "desc" }],
    select: { id: true, sentAt: true, level: true },
  });
}

// Réservation courte sous le verrou commun aux paiements. Aucun appel réseau dans la transaction.
export async function reserveWorkReminder(
  societyId: string, invoiceId: string,
  expected: { email: string; cents: number; lastId: string | null },
  data: Prisma.ReminderUncheckedCreateInput,
) {
  return prisma.$transaction(async tx => {
    await lockInvoices(tx, [invoiceId]);
    const fresh = await tx.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: {
        ...INVOICE_REMAINING_DUE_SELECT, tenantId: true, invoiceType: true, status: true, dueDate: true, leaseId: true,
        lease: { select: { societyId: true, tenant: { select: { id: true, billingEmail: true, email: true } } } },
      },
    });
    const tenant = fresh?.lease?.tenant;
    const latest = await latestSentReminder(societyId, invoiceId, tx);
    if (!fresh || !tenant || fresh.lease?.societyId !== societyId || fresh.leaseId !== data.leaseId ||
        tenant.id !== fresh.tenantId || tenant.id !== data.tenantId || (tenant.billingEmail || tenant.email) !== expected.email ||
        fresh.status === "LITIGIEUX" || !isInvoiceOverdue(fresh, new Date()) ||
        toCents(invoiceRemainingDue(fresh, { basis: "locataire" })) !== expected.cents ||
        (latest?.id ?? null) !== expected.lastId) {
      throw new PaymentConflictError("La facture, le destinataire ou les relances ont changé. Actualisez avant d’envoyer.");
    }
    const sending = await tx.reminder.findFirst({
      where: { leaseId: fresh.leaseId!, invoiceIds: { has: invoiceId }, emailStatus: "sending",
        createdAt: { gte: new Date(Date.now() - 15 * 60_000) } },
      select: { id: true },
    });
    if (sending) throw new PaymentConflictError("Une relance est déjà en cours. Vérifiez son résultat avant de réessayer.");
    const { balances } = await computeTenantBalanceContext(societyId, [tenant.id], tx);
    if (toCents(balances.get(tenant.id) ?? 0) < expected.cents) {
      throw new PaymentConflictError("Vérifiez les crédits du locataire avant de relancer cette facture.");
    }
    return tx.reminder.create({ data: { ...data, emailStatus: "sending" } });
  });
}
