"use server";

import { revalidatePath } from "next/cache";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { PaymentConflictError } from "@/lib/payment-locks";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { getTenantDisplayName } from "@/lib/tenant-format";
import { formatDateFr } from "@/lib/paris-date";
import { getAllEmailCopyBcc } from "@/lib/email-copy";
import { getMandataireBccEmails } from "@/lib/tenant-email-routing";
import { sendInvoiceReminderEmail } from "@/lib/email";
import { consumeEmailQuota } from "@/lib/email-quota";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { reserveRefacturationReminder, type ReminderSnapshot } from "@/lib/refacturation-reminder";
import type { ActionResult } from "./society";

export async function sendRefacturationReminder(
  societyId: string, invoiceId: string, expected: ReminderSnapshot,
): Promise<ActionResult> {
  try {
    const { userId } = await requireSocietyActionContext(societyId, {
      minRole: "GESTIONNAIRE", module: "relances", permission: "write",
    });
    const { proofId, context, address, bill, invoiceNumber } =
      await reserveRefacturationReminder(societyId, invoiceId, userId, expected);
    const [internal, representatives] = await Promise.all([
      getAllEmailCopyBcc(societyId), getMandataireBccEmails(bill.tenantId, "reminder", [address]),
    ]);
    const quotaError = await consumeEmailQuota(societyId);
    const unchanged = !quotaError && await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId, updatedAt: bill.updatedAt, status: bill.status,
        tenantId: bill.tenantId, tenant: { societyId, updatedAt: bill.tenant.updatedAt, deletedAt: null },
        society: { isActive: true, isDemo: false } },
      select: { id: true },
    });
    if (!unchanged) {
      await prisma.emailDeliveryProof.updateMany({ where: { id: proofId, societyId, status: "SENDING" }, data: { status: "FAILED" } });
      return { success: false, error: quotaError ?? "La facture ou les coordonnées ont changé. Actualisez le dossier." };
    }
    const result = await sendInvoiceReminderEmail({
      to: address, tenantName: getTenantDisplayName(bill.tenant), invoiceNumber,
      amount: expected.cents / 100, dueDate: formatDateFr(bill.dueDate), societyName: bill.society.name,
      bcc: [...new Set([...internal, ...representatives])],
      reservation: { proofId, context },
    });
    if (!result.success || result.proofError) {
      return { success: false, error: result.uncertain || result.proofError
        ? "Envoi non confirmé. Vérifiez la preuve avant de recommencer."
        : "Rappel non envoyé. Vérifiez les coordonnées et le suivi des envois." };
    }
    const delivered = await prisma.emailDeliveryProof.findFirst({
      where: { id: proofId, societyId, status: { in: ["SENT", "DELIVERED", "DELIVERY_DELAYED"] } },
      select: { id: true },
    });
    if (!delivered) return { success: false, error: "Rappel non confirmé. Consultez le suivi des envois." };
    await prisma.invoice.updateMany({
      where: { id: invoiceId, societyId, tenantId: bill.tenantId, status: bill.status, leaseId: null },
      data: { status: "RELANCEE" },
    });
    await createAuditLog({ societyId, userId, action: "CREATE", entity: context.entityType,
      entityId: invoiceId, details: { proofId, cents: expected.cents } });
    revalidatePath("/a-traiter");
    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof UnauthenticatedActionError || error instanceof PaymentConflictError) {
      return { success: false, error: error.message };
    }
    console.error("[sendRefacturationReminder]", error);
    return { success: false, error: "Envoi non confirmé. Vérifiez le suivi des envois avant de réessayer." };
  }
}
