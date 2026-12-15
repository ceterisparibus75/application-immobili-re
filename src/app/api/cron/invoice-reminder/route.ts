import { triggerEventWorkflows } from "@/lib/workflow-engine";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { INVOICE_REMAINING_DUE_SELECT, UNPAID_EPSILON } from "@/lib/invoice-unpaid";
import { invoiceOutstanding } from "@/lib/invoice-outstanding";

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: "CRON_SECRET non configuré" }, { status: 500 });
  }
  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  try {
    const now = new Date();

    // 0. Corriger les quittances incorrectement marquées EN_RETARD/RELANCEE
    await prisma.invoice.updateMany({
      where: {
        invoiceType: "QUITTANCE",
        status: { in: ["EN_RETARD", "RELANCEE"] },
      },
      data: { status: "VALIDEE" },
    });

    // 0 bis. Un avoir n'est jamais « en retard » ni relancé : il est dû par le bailleur
    // (remboursement ou imputation), pas par le locataire (15/12/2026).
    await prisma.invoice.updateMany({
      where: {
        invoiceType: "AVOIR",
        status: { in: ["EN_RETARD", "RELANCEE"] },
      },
      data: { status: "ENVOYEE" },
    });

    // 1. Passer en EN_RETARD les factures dont l'échéance est dépassée (hors quittances).
    // ⚠️ sentAt: { not: null } est obligatoire : une facture jamais envoyée au
    // locataire ne peut pas être "en retard" — on relancerait pour un appel
    // qu'il n'a jamais reçu (incident Crystal juin 2026).
    const overdueResult = await prisma.invoice.updateManyAndReturn({
      select: { id: true },
      where: {
        status: { in: ["VALIDEE", "ENVOYEE", "EN_ATTENTE", "PARTIELLEMENT_PAYE"] },
        invoiceType: { notIn: ["QUITTANCE", "AVOIR"] },
        dueDate: { lt: now },
        sentAt: { not: null },
      },
      data: { status: "EN_RETARD" },
    });

    const newlyOverdue = new Set(overdueResult.map((invoice) => invoice.id));

    // 2. Auto-escalade : créer des relances automatiques
    let remindersCreated = 0;

    const overdueInvoices = await prisma.invoice.findMany({
      where: {
        status: { in: ["EN_RETARD", "RELANCEE"] },
        invoiceType: { notIn: ["QUITTANCE", "AVOIR"] },
        dueDate: { lt: now },
        sentAt: { not: null }, // Safety belt : ne jamais relancer un appel jamais envoyé
      },
      include: {
        tenant: { select: { id: true, email: true } },
        lease: { select: { id: true, societyId: true } },
        payments: { select: { amount: true } },
        creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
      },
    });

    for (const invoice of overdueInvoices) {
      if (!invoice.lease) continue;
      // Règle unique des impayés (src/lib/invoice-unpaid.ts) : une facture déjà couverte par
      // ses paiements et ses avoirs émis (avoir non lettré, par ex.) n'est jamais relancée.
      const remaining = invoiceOutstanding(invoice, { basis: "locataire" });
      if (remaining <= UNPAID_EPSILON) continue;

      const societyId = invoice.societyId;
      if (newlyOverdue.has(invoice.id)) {
        await triggerEventWorkflows("invoice.overdue", {
          societyId, entityType: "Invoice", entityId: invoice.id,
          entityData: { amount: remaining },
        });
      }
      const leaseId = invoice.lease.id;
      const daysSinceDue = Math.floor(
        (now.getTime() - invoice.dueDate.getTime()) / (1000 * 60 * 60 * 24)
      );

      // Trouver le scénario de relance par défaut
      const scenario = await prisma.reminderScenario.findFirst({
        where: { societyId, isDefault: true, isActive: true },
        include: { steps: { orderBy: { daysAfterDue: "asc" } } },
      });
      if (!scenario) continue;

      // Vérifier les relances déjà envoyées pour ce bail contenant cette facture
      const existingReminders = await prisma.reminder.findMany({
        where: { leaseId },
        select: { level: true, invoiceIds: true },
      });
      // Niveaux déjà envoyés pour cette facture spécifique
      const sentLevels = new Set(
        existingReminders
          .filter((r) => r.invoiceIds.includes(invoice.id))
          .map((r) => r.level)
      );

      // Trouver la prochaine étape applicable
      for (const step of scenario.steps) {
        if (daysSinceDue >= step.daysAfterDue && !sentLevels.has(step.level)) {
          if (step.requiresValidation) continue; // Pas d'auto-envoi pour les mises en demeure

          await prisma.reminder.create({
            data: {
              leaseId,
              tenantId: invoice.tenantId,
              level: step.level,
              invoiceIds: [invoice.id],
              totalAmount: remaining,
              channel: step.channel,
              subject: step.subject,
              body: step.bodyTemplate,
              sentAt: now,
              isSent: true,
            },
          });

          await prisma.invoice.update({
            where: { id: invoice.id },
            data: { status: "RELANCEE" },
          });

          remindersCreated++;
          break; // Une seule relance par exécution de cron
        }
      }
    }

    return NextResponse.json({
      success: true,
      overdueMarked: overdueResult.length,
      remindersCreated,
    });
  } catch (error) {
    console.error("[cron/invoice-reminder]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
