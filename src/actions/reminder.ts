"use server";

import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, isInvoiceUnpaid } from "@/lib/invoice-unpaid";
import { PaymentConflictError } from "@/lib/payment-locks";
import { reserveWorkReminder } from "@/lib/work-reminder";
import { toCents } from "@/lib/money-cents";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { sendReminderEmail } from "@/lib/email";
import { getAllEmailCopyBcc } from "@/lib/email-copy";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "./society";
import type { ReminderLevel } from "@/generated/prisma/client";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { consumeEmailQuota } from "@/lib/email-quota";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

const LEVEL_MAP: Record<ReminderLevel, 1 | 2 | 3> = {
  RELANCE_1: 1,
  RELANCE_2: 2,
  MISE_EN_DEMEURE: 3,
  CONTENTIEUX: 3,
};

const LEVEL_SUBJECTS: Record<ReminderLevel, string> = {
  RELANCE_1: "Rappel amiable — Loyer impayé",
  RELANCE_2: "Relance formelle — Loyer impayé",
  MISE_EN_DEMEURE: "Mise en demeure de payer",
  CONTENTIEUX: "Mise en contentieux",
};

/**
 * Envoie une relance manuelle pour une facture en retard.
 * Crée un enregistrement Reminder et envoie l'email au locataire.
 */
export async function sendManualReminder(
  societyId: string,
  invoiceId: string,
  level: ReminderLevel,
  expected?: { email: string; cents: number; lastId: string | null },
): Promise<ActionResult<{ reminderId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "relances", permission: "write" });

    // Récupérer la facture avec toutes les infos nécessaires
    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      include: {
        lease: {
          include: {
            tenant: {
              select: {
                id: true,
                email: true,
                billingEmail: true,
                entityType: true,
                companyName: true,
                firstName: true,
                lastName: true,
              },
            },
            society: {
              select: {
                name: true,
                id: true,
                stripeConnectId: true,
                stripeConnectStatus: true,
              },
            },
          },
        },
        payments: { select: { amount: true } },
        creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
      },
    });

    if (!invoice) return { success: false, error: "Facture introuvable" };
    // Règle unique des impayés (src/lib/invoice-unpaid.ts) : on ne relance ni un avoir, ni une
    // quittance, ni une facture soldée (paiements + avoirs émis), annulée ou en brouillon.
    if (!isInvoiceUnpaid(invoice, { basis: "locataire" })) {
      return { success: false, error: "Cette facture n'est pas impayée : rien à relancer (avoir, quittance, facture soldée par paiement ou avoir, brouillon ou annulée)" };
    }
    if (!invoice.leaseId) return { success: false, error: "Facture non liée à un bail" };
    if (!invoice.lease?.tenant) return { success: false, error: "Locataire non trouvé" };

    const tenant = invoice.lease.tenant;
    const tenantEmail = tenant.billingEmail || tenant.email;
    if (!tenantEmail) return { success: false, error: "Le locataire n'a pas d'email" };

    // Reste dû par le locataire : TTC − paiements − avoirs émis rattachés.
    const remaining = invoiceRemainingDue(invoice, { basis: "locataire" });

    if (expected) {
      if (tenant.id !== invoice.tenantId || invoice.lease.society?.id !== societyId ||
          invoice.status === "LITIGIEUX" || invoice.dueDate >= new Date() ||
          tenantEmail !== expected.email || toCents(remaining) !== expected.cents) {
        return { success: false, error: "La facture, le destinataire ou les relances ont changé. Actualisez avant d’envoyer." };
      }
    }

    const tenantName =
      tenant.entityType === "PERSONNE_MORALE"
        ? (tenant.companyName ?? "")
        : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim();

    const societyName = invoice.lease.society?.name ?? "";
    const subject = LEVEL_SUBJECTS[level];

    // Créer l'enregistrement Reminder
    const reminderData = {
        leaseId: invoice.leaseId as string,
        tenantId: tenant.id,
        level,
        invoiceIds: [invoiceId],
        totalAmount: remaining,
        channel: "email",
        subject,
        body: `Relance ${level} pour la facture ${invoice.invoiceNumber ?? invoiceId}`,
    };
    const reminder = expected
      ? await reserveWorkReminder(societyId, invoiceId, expected, reminderData)
      : await prisma.reminder.create({ data: reminderData });

    // Générer / réutiliser un lien de paiement Stripe si la société est
    // connectée et qu'il reste un montant dû (A300 : un paiement en ligne
    // antérieur ne bloque plus le lien quand un rejet a rouvert la facture).
    let paymentUrl: string | null = null;
    const canOfferOnlinePayment =
      invoice.lease.society?.stripeConnectId &&
      invoice.lease.society?.stripeConnectStatus === "active" &&
      remaining > 0;
    if (canOfferOnlinePayment) {
      try {
        const { createInvoicePaymentLink } = await import("@/actions/tenant-payment");
        const res = await createInvoicePaymentLink(societyId, invoiceId);
        if (res.success && res.data?.url) paymentUrl = res.data.url;
      } catch (err) {
        // Non bloquant : la relance part sans le CTA de paiement
        console.error("[sendManualReminder] createInvoicePaymentLink", err);
      }
    }

    // Envoyer l'email — BCC = copies internes + mandataires "reçoit relances"
    const { getMandataireBccEmails } = await import("@/lib/tenant-email-routing");
    const [internalBcc, mandataireBcc] = await Promise.all([
      getAllEmailCopyBcc(societyId),
      getMandataireBccEmails(tenant.id, "reminder", [tenantEmail]),
    ]);
    const bcc = [
      ...(Array.isArray(internalBcc) ? internalBcc : internalBcc ? [internalBcc] : []),
      ...mandataireBcc,
    ];
    const emailQuotaError = await consumeEmailQuota(societyId);
    if (emailQuotaError) {
      if (expected) await prisma.reminder.update({ where: { id: reminder.id }, data: { emailStatus: "failed" } });
      return { success: false, error: emailQuotaError };
    }
    const emailResult = await sendReminderEmail({
      to: tenantEmail,
      tenantName,
      amount: remaining,
      dueDate: invoice.dueDate.toLocaleDateString("fr-FR"),
      invoiceRef: invoice.invoiceNumber ?? invoiceId,
      reminderLevel: LEVEL_MAP[level],
      societyName,
      bcc,
      paymentUrl,
    });

    // Marquer comme envoyée
    await prisma.reminder.update({
      where: { id: reminder.id },
      data: {
        isSent: emailResult.success,
        sentAt: emailResult.success ? new Date() : null,
        emailStatus: emailResult.success ? "sent" : "failed",
      },
    });

    // Une relance effectivement envoyée sort la facture de la simple file "en retard".
    if (
      emailResult.success &&
      ["VALIDEE", "ENVOYEE", "EN_ATTENTE", "EN_RETARD", "PARTIELLEMENT_PAYE"].includes(
        invoice.status,
      )
    ) {
      await prisma.invoice.updateMany({
        where: { id: invoiceId, societyId, status: invoice.status },
        data: { status: "RELANCEE" },
      });
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Reminder",
      entityId: reminder.id,
      details: { invoiceId, level, tenantEmail },
    });

    revalidatePath("/relances");
    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);

    if (!emailResult.success) {
      return {
        success: true,
        data: { reminderId: reminder.id },
        error: "Relance enregistrée mais l'email n'a pas pu être envoyé",
      };
    }

    return { success: true, data: { reminderId: reminder.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[sendManualReminder]", error);
    return { success: false, error: "Erreur lors de l'envoi de la relance" };
  }
}

/**
 * Envoie des relances en masse pour une liste de factures.
 * Retourne le nombre de succès et d'échecs.
 */
export async function sendBulkReminders(
  societyId: string,
  invoiceIds: string[],
  level: ReminderLevel
): Promise<ActionResult<{ sent: number; failed: number }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "relances", permission: "write" });

    let sent = 0;
    let failed = 0;

    for (const invoiceId of invoiceIds) {
      const result = await sendManualReminder(societyId, invoiceId, level);
      if (result.success && !result.error) sent++;
      else failed++;
    }

    return { success: true, data: { sent, failed } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[sendBulkReminders]", error);
    return { success: false, error: "Erreur lors de l'envoi des relances" };
  }
}
