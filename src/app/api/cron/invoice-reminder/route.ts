import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { triggerEventWorkflows } from "@/lib/workflow-engine";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { INVOICE_REMAINING_DUE_SELECT, UNPAID_EPSILON } from "@/lib/invoice-unpaid";
import { invoiceOutstanding } from "@/lib/invoice-outstanding";
import { sendReminderEmail } from "@/lib/email";
import { getAllEmailCopyBcc } from "@/lib/email-copy";
import { getMandataireBccEmails } from "@/lib/tenant-email-routing";
import { reportError } from "@/lib/non-blocking-log";
import { deliverEmail } from "@/lib/email-delivery";
import type { Prisma, ReminderLevel } from "@/generated/prisma/client";
import { emitInvoiceEvents, groupIdsBySociety } from "@/lib/webhooks/business-events";
import {
  invoiceOverdueTransitionLogs,
  loadPendingInvoiceOverdueEvents,
  markInvoiceOverdueEventsHandled,
} from "@/lib/invoice-overdue-events";

/** Niveau du modèle de courriel de relance (src/lib/email.ts › sendReminderEmail). */
const LEVEL_MAP: Record<ReminderLevel, 1 | 2 | 3> = {
  RELANCE_1: 1,
  RELANCE_2: 2,
  MISE_EN_DEMEURE: 3,
  CONTENTIEUX: 3,
};

/** Statuts de courriel posés sur une relance automatique non envoyée. */
const EMAIL_STATUS_FAILED = "failed";
const EMAIL_STATUS_NO_EMAIL = "no_email";

/** Canal de l'étape : « email », « email+courrier »… (casse indifférente). */
function isEmailChannel(channel: string | null | undefined): boolean {
  return !channel || channel.toLowerCase().includes("email");
}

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
    // A291 : la transition est enregistrée dans le journal d'audit DANS LA MÊME TRANSACTION
    // (src/lib/invoice-overdue-events.ts) ; le déclenchement interne invoice.overdue se fonde
    // sur cet état persistant et ne se perd plus si la suite du passage échoue.
    const overdueResult = await prisma.$transaction(async (tx) => {
      const rows = await tx.invoice.updateManyAndReturn({
        select: { id: true, societyId: true },
        where: {
          society: { ...NOT_DEMO_SOCIETY, isActive: true },
          status: { in: ["VALIDEE", "ENVOYEE", "EN_ATTENTE", "PARTIELLEMENT_PAYE"] },
          invoiceType: { notIn: ["QUITTANCE", "AVOIR"] },
          dueDate: { lt: now },
          sentAt: { not: null },
        },
        data: { status: "EN_RETARD" },
      });
      if (rows.length > 0) {
        // Aucune transition pour la société de démonstration (aucune automatisation n'y part).
        const demoSocieties = await tx.society.findMany({
          where: { id: { in: [...new Set(rows.map((row) => row.societyId))] }, isDemo: true },
          select: { id: true },
        });
        const demoIds = new Set(demoSocieties.map((society) => society.id));
        const tracked = rows.filter((row) => !demoIds.has(row.societyId));
        if (tracked.length > 0) {
          await tx.auditLog.createMany({ data: invoiceOverdueTransitionLogs(tracked) });
        }
      }
      return rows;
    // Délai porté à 60 s (attente de connexion 10 s) : le délai par défaut (5 s) ne suffit
    // pas quand des centaines de factures passent en retard le même lundi.
    }, { timeout: 60_000, maxWait: 10_000 });

    // Webhook invoice.overdue (API publique) : une fois par passage réel au statut
    // EN_RETARD (seules les lignes modifiées sont rendues), société par société ;
    // la société de démonstration n'émet rien (filtre de emitWebhookEvents).
    for (const [societyId, invoiceIds] of groupIdsBySociety(overdueResult)) {
      await emitInvoiceEvents(societyId, "invoice.overdue", invoiceIds);
    }

    // 2. Auto-escalade : créer ET envoyer les relances automatiques.
    // A25 (17/12/2026) : la relance n'est marquée envoyée (isSent, sentAt) et la facture
    // RELANCEE qu'après un envoi Resend réussi ; sinon la relance reste « échouée » et la
    // facture est inchangée.
    let remindersCreated = 0;
    let remindersFailed = 0;
    let remindersWithoutEmail = 0;
    let overdueEventsTriggered = 0;
    let overdueEventsFailed = 0;

    const eligible = {
      where: {
        status: { in: ["EN_RETARD", "RELANCEE"] },
        invoiceType: { notIn: ["QUITTANCE", "AVOIR"] },
        dueDate: { lt: now },
        sentAt: { not: null }, // Safety belt : ne jamais relancer un appel jamais envoyé
        society: { ...NOT_DEMO_SOCIETY, isActive: true }, // Jamais de relance dans la société de démonstration (A264)
      },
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
        society: { select: { name: true } },
        lease: { select: { id: true, societyId: true } },
        payments: { select: { amount: true } },
        creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
      },
    } satisfies Prisma.InvoiceFindManyArgs;
    const overdueInvoices = await prisma.invoice.findMany(eligible);

    // A291 : transitions « passée en retard » non encore traitées (y compris celles d'un
    // passage précédent interrompu), par facture.
    const pendingOverdueEvents = await loadPendingInvoiceOverdueEvents(overdueInvoices);

    for (const invoice of overdueInvoices) {
      const societyId = invoice.societyId;
      const transitionIds = pendingOverdueEvents.get(invoice.id);
      // Règle unique des impayés (src/lib/invoice-unpaid.ts) : une facture déjà couverte par
      // ses paiements et ses avoirs émis (avoir non lettré, par ex.) n'est jamais relancée.
      const remaining = invoice.lease ? invoiceOutstanding(invoice, { basis: "locataire" }) : 0;
      if (!invoice.lease || remaining <= UNPAID_EPSILON) {
        // Facture sans bail ou déjà couverte : la transition est close « sans objet » dès ce
        // passage, au lieu d'être relue chaque semaine et déclenchée des mois plus tard.
        if (transitionIds?.length) {
          try {
            await markInvoiceOverdueEventsHandled(invoice, transitionIds, "sans-objet");
          } catch (error) {
            reportError("cron/invoice-reminder.overdue-event-log", error, { societyId, invoiceId: invoice.id });
          }
        }
        continue;
      }
      if (transitionIds?.length) {
        // Clé = transition la plus récente : chaque workflow réserve event-<clé>-<workflow>,
        // un rejeu ne relance jamais une exécution déjà réservée.
        const triggered = await triggerEventWorkflows("invoice.overdue", {
          societyId, entityType: "Invoice", entityId: invoice.id,
          entityData: { amount: remaining },
        }, { idempotencyKey: transitionIds[transitionIds.length - 1] });
        if (!triggered?.ok) {
          overdueEventsFailed++;
          reportError(
            "cron/invoice-reminder.overdue-event",
            new Error("Automatisations « facture en retard » non déclenchées : nouvel essai au prochain passage de la tâche (lundi suivant)"),
            { societyId, invoiceId: invoice.id }
          );
        } else {
          try {
            await markInvoiceOverdueEventsHandled(invoice, transitionIds, triggered);
            overdueEventsTriggered++;
          } catch (error) {
            // Le déclenchement a eu lieu ; au prochain passage, la même clé retrouve les
            // exécutions réservées (aucun doublon) puis le traitement est enregistré.
            overdueEventsFailed++;
            reportError("cron/invoice-reminder.overdue-event-log", error, { societyId, invoiceId: invoice.id });
          }
        }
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

      // A26 (17/12/2026) : seules les relances effectivement envoyées font progresser le
      // scénario. Une relance manuelle ou automatique échouée ne compte pas : le niveau
      // est retenté au passage suivant.
      const existingReminders = await prisma.reminder.findMany({
        where: { leaseId },
        select: { level: true, invoiceIds: true, isSent: true, emailStatus: true },
      });
      const remindersForInvoice = existingReminders.filter((r) => r.invoiceIds.includes(invoice.id));
      const sentLevels = new Set(remindersForInvoice.filter((r) => r.isSent).map((r) => r.level));

      // Pas d'envoi automatique pour une étape à valider (mise en demeure) ni pour une étape
      // « courrier » seul : seul le courriel part automatiquement.
      const step = scenario.steps.find(
        (s) =>
          daysSinceDue >= s.daysAfterDue &&
          !sentLevels.has(s.level) &&
          !s.requiresValidation &&
          isEmailChannel(s.channel)
      );
      if (!step) continue;

      const tenant = invoice.tenant;
      const tenantEmail = tenant?.billingEmail || tenant?.email || null;
      const invoiceRef = invoice.invoiceNumber ?? invoice.id;

      if (!tenantEmail) {
        // Locataire sans adresse : rien n'est marqué envoyé. Le cas est signalé une seule
        // fois par facture et par niveau (relance « non envoyée » visible dans l'historique
        // des relances + journal Sentry), sans recréer de ligne à chaque passage.
        remindersWithoutEmail++;
        const alreadyFlagged = remindersForInvoice.some(
          (r) => r.level === step.level && !r.isSent && r.emailStatus === EMAIL_STATUS_NO_EMAIL
        );
        if (!alreadyFlagged) {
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
              isSent: false,
              sentAt: null,
              emailStatus: EMAIL_STATUS_NO_EMAIL,
            },
          });
          reportError(
            "cron/invoice-reminder.no-email",
            new Error("Relance automatique non envoyée : le locataire n'a pas d'adresse électronique"),
            { societyId, invoiceId: invoice.id, leaseId, tenantId: invoice.tenantId, level: step.level }
          );
        }
        continue;
      }

      const currentWhere = {
        ...eligible.where, id: invoice.id, societyId, leaseId, tenantId: invoice.tenantId,
        updatedAt: invoice.updatedAt,
      };
      // Le règlement, les avoirs ou le destinataire peuvent changer pendant le passage.
      const stillDue = async (db: Prisma.TransactionClient) => {
        const fresh = await db.invoice.findFirst({ ...eligible, where: currentWhere });
        return fresh && (fresh.tenant?.billingEmail || fresh.tenant?.email) === tenantEmail &&
          invoiceOutstanding(fresh, { basis: "locataire" }) === remaining;
      };
      const markSent = async (tx: Prisma.TransactionClient, id: string, sentAt: Date) => {
        // Ne pas écraser un règlement ou une annulation intervenus pendant l’envoi.
        await tx.invoice.updateMany({
          where: { ...currentWhere, status: "EN_RETARD" },
          data: { status: "RELANCEE" },
        });
        await tx.reminder.update({ where: { id }, data: { isSent: true, sentAt, emailStatus: "sent" } });
      };

      // La relance est d'abord enregistrée NON envoyée ; elle ne passe envoyée qu'après Resend.
      // Une seule réservation par facture et niveau, y compris si deux passages
      // ont lu le même historique. Aucun appel réseau pendant la transaction.
      const reminder = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${invoice.id}
          AND "societyId" = ${societyId} FOR UPDATE`;
        const prior = await tx.reminder.findFirst({
          where: {
            leaseId, level: step.level, invoiceIds: { has: invoice.id },
            OR: [{ isSent: true }, { emailStatus: "auto_pending" }],
          },
          select: { id: true, isSent: true, createdAt: true },
        });
        if (prior) {
          if (!prior.isSent) {
            // Si le processus a été interrompu après acceptation par la messagerie,
            // rapprocher la preuve au lieu de renvoyer le message.
            const proof = await tx.emailDeliveryProof.findFirst({
              where: { societyId, entityType: "Reminder", entityId: prior.id, providerMessageId: { not: null } },
              select: { sentAt: true },
            });
            if (proof) {
              await markSent(tx, prior.id, proof.sentAt);
            } else if (now.getTime() - prior.createdAt.getTime() > 15 * 60_000) {
              remindersFailed++;
              reportError("cron/invoice-reminder.pending", new Error("Envoi à vérifier avant reprise"),
                { societyId, invoiceId: invoice.id, reminderId: prior.id });
            }
          }
          return null;
        }
        if (!(await stillDue(tx))) return null;
        return tx.reminder.create({
          data: {
            leaseId,
            tenantId: invoice.tenantId,
            level: step.level,
            invoiceIds: [invoice.id],
            totalAmount: remaining,
            channel: step.channel,
            subject: step.subject,
            body: step.bodyTemplate,
            isSent: false,
            sentAt: null,
            emailStatus: "auto_pending",
          },
          select: { id: true },
        });
      }, { isolationLevel: "ReadCommitted" });
      if (!reminder) continue;

      const tenantName =
        tenant?.entityType === "PERSONNE_MORALE"
          ? (tenant.companyName ?? "")
          : `${tenant?.firstName ?? ""} ${tenant?.lastName ?? ""}`.trim();

      // Même mécanisme que les relances manuelles (src/actions/reminder.ts) : modèle
      // sendReminderEmail, copies internes et mandataires « reçoit les relances » en copie cachée.
      // deliverEmail (src/lib/email-delivery.ts) signale l'échec et ne lève jamais.
      const outcome = await deliverEmail(
        "cron/invoice-reminder.send-failed",
        async () => {
          const [internalBcc, mandataireBcc] = await Promise.all([
            getAllEmailCopyBcc(societyId),
            tenant ? getMandataireBccEmails(tenant.id, "reminder", [tenantEmail]) : Promise.resolve([]),
          ]);
          const active = await prisma.society.findFirst({
            where: { id: societyId, isActive: true, isDemo: false }, select: { id: true },
          });
          if (!active) return { success: false, error: "Société inactive ou indisponible" };
          if (!(await stillDue(prisma))) return { success: false, error: "Facture ou destinataire modifié" };
          return sendReminderEmail({
            idempotencyKey: `auto-reminder-${reminder.id}`,
            to: tenantEmail,
            tenantName,
            amount: remaining,
            dueDate: invoice.dueDate.toLocaleDateString("fr-FR"),
            invoiceRef,
            reminderLevel: LEVEL_MAP[step.level],
            societyName: invoice.society?.name ?? "",
            bcc: [...internalBcc, ...mandataireBcc],
            proofContext: {
              societyId,
              entityType: "Reminder",
              entityId: reminder.id,
              tenantId: invoice.tenantId,
              leaseId,
              invoiceId: invoice.id,
              recipientName: tenantName || null,
              evidence: { origin: "cron/invoice-reminder", level: step.level },
            },
          });
        },
        { societyId, invoiceId: invoice.id, reminderId: reminder.id, level: step.level }
      );

      if (!outcome.ok) {
        await prisma.reminder.update({
          where: { id: reminder.id },
          data: { isSent: false, sentAt: null, emailStatus: outcome.uncertain ? "auto_pending" : EMAIL_STATUS_FAILED },
        });
        remindersFailed++;
        continue;
      }

      await prisma.$transaction((tx) => markSent(tx, reminder.id, new Date()));
      remindersCreated++;
    }

    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts). Une
    // relance sans adresse n'est pas un échec d'envoi (signalée par reportError).
    return cronJsonResponse(
      {
        overdueMarked: overdueResult.length,
        remindersCreated,
        remindersFailed,
        remindersWithoutEmail,
        ...(overdueEventsTriggered > 0 || overdueEventsFailed > 0 ? { overdueEventsTriggered, overdueEventsFailed } : {}),
      },
      { succeeded: remindersCreated + overdueEventsTriggered, failed: remindersFailed + overdueEventsFailed }
    );
  } catch (error) {
    console.error("[cron/invoice-reminder]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
