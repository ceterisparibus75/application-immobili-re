import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  generateConsolidatedReport,
  computeNextRunAt,
  computeReportYear,
  getReportLabel,
  getFrequencyLabel,
  reportSchedulePeriodKey,
  REPORT_SCHEDULE_PROOF_ENTITY,
} from "@/lib/reports/consolidated";
import { classifyRecipientProofs, normalizeRecipient } from "@/lib/report-delivery-proofs";
import { SCHEDULE_CLAIM_MS } from "@/lib/reports/schedule-sending";
import { sendConsolidatedReportEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { deliverEmail } from "@/lib/email-delivery";
import { reportError } from "@/lib/non-blocking-log";
import { sendDueDataroomReports, type DataroomReportsSummary } from "@/lib/dataroom-reports";

/**
 * Bilan des rapports de dataroom dans le résultat du passage (A282, 16/12/2026) :
 * chaque dataroom envoyée compte comme une réussite, chaque dataroom en échec
 * (aucun destinataire joint, erreur) ou partielle (A445) comme un échec ; une panne de l'ensemble
 * (`null`) compte comme un échec.
 */
function dataroomCounts(datarooms: DataroomReportsSummary | null): { succeeded: number; failed: number } {
  if (!datarooms) return { succeeded: 0, failed: 1 };
  // A445 : une dataroom envoyée avec un destinataire refusé ou rejeté compte aussi en échec.
  return { succeeded: datarooms.sent, failed: datarooms.errors + (datarooms.partial ?? 0) };
}

/**
 * Réservation d'une échéance (`SCHEDULE_CLAIM_MS`, A362, 16/12/2026) : pendant l'envoi,
 * `nextRunAt` est repoussée d'autant, ce qui écarte un passage concurrent. Une
 * panne au milieu laisse la planification réservée jusqu'à cette échéance, puis
 * elle est reprise : les destinataires déjà servis ne sont pas relancés. Constante partagée
 * avec la page Planification (avertissement A446, `src/lib/reports/schedule-sending.ts`).
 */

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: "CRON_SECRET non configuré" }, { status: 500 });
  }
  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  let datarooms: DataroomReportsSummary | null | undefined;
  try {
    const now = new Date();

    // 0. A267 (16/12/2026) : rapports de consultation programmés des datarooms
    // (`Dataroom.reportSettings`). Un échec ici n'empêche pas les rapports consolidés.
    datarooms = await sendDueDataroomReports(now).catch((dataroomError) => {
      reportError("cron/send-reports.datarooms-failed", dataroomError);
      return null;
    });

    // 1. Trouver les planifications actives dont la date d'exécution est atteinte
    const dueSchedules = await prisma.reportSchedule.findMany({
      where: {
        isActive: true,
        nextRunAt: { lte: now },
        society: NOT_DEMO_SOCIETY,
      },
      include: {
        society: { select: { name: true } },
      },
    });

    // A282 : même sans rapport consolidé dû, le résultat des datarooms décide de
    // l'issue (avant : HTTP 200 « succès » malgré des envois de dataroom en échec).
    const roomCounts = dataroomCounts(datarooms);
    if (dueSchedules.length === 0) {
      return cronJsonResponse(
        { message: "Aucune planification à exécuter", sent: 0, datarooms },
        roomCounts,
      );
    }

    let sent = 0;
    let errors = 0;
    let skipped = 0;
    let partial = 0;
    let changedDuringSend = 0;
    let emailsSent = 0;
    let emailsFailed = 0;
    let emailsAlreadySent = 0;
    let emailsRejected = 0;

    for (const schedule of dueSchedules) {
      // 1. A362 : réserver l'échéance AVANT tout envoi (mise à jour conditionnelle sur
      // la valeur lue) : un passage concurrent qui a lu la même échéance n'obtient rien.
      // Clé de période calculée sur l'échéance LUE, avant la réservation : une reprise de
      // la même échéance (réservation levée) retrouve la même clé, même un autre mois.
      const periodKey = reportSchedulePeriodKey(schedule.frequency, schedule.nextRunAt);
      const claimUntil = new Date(now.getTime() + SCHEDULE_CLAIM_MS);
      const claim = await prisma.reportSchedule.updateMany({
        where: { id: schedule.id, isActive: true, nextRunAt: schedule.nextRunAt },
        data: { nextRunAt: claimUntil },
      });
      if (claim.count === 0) {
        skipped++;
        continue;
      }
      const context = { scheduleId: schedule.id, societyId: schedule.societyId };
      // Rien n'a été remis : l'échéance redevient due (retentée au prochain passage).
      const release = () =>
        prisma.reportSchedule
          .updateMany({ where: { id: schedule.id, nextRunAt: claimUntil }, data: { nextRunAt: schedule.nextRunAt } })
          .catch((releaseError) => reportError("cron/send-reports.release-failed", releaseError, context));

      try {
        // 2. Suivi par destinataire et période (clé stable, échéance lue) : les preuves
        // d'envoi de la période (src/lib/report-delivery-proofs.ts). Un destinataire déjà
        // servi, dont l'envoi est incertain (preuve « en cours d'envoi » restée sans réponse)
        // ou dont l'adresse a été rejetée (A444) n'est jamais relancé dans la période.
        const entityId = `${schedule.id}:${periodKey}`;
        const proofs = await prisma.emailDeliveryProof.findMany({
          where: { entityType: REPORT_SCHEDULE_PROOF_ENTITY, entityId, provider: "resend" },
          select: { recipientEmail: true, status: true },
        });
        const known = classifyRecipientProofs(schedule.recipients, proofs);
        const uncertain = [...known.uncertain];
        let delivered = known.delivered.length + known.uncertain.length;
        let failed = 0;
        emailsAlreadySent += delivered;
        // A444 : un rejet connu (BOUNCED) n'est ni renvoyé ni compté comme envoyé.
        emailsRejected += known.rejected.length;

        if (known.pending.length > 0) {
          // 3. Déterminer l'année du rapport
          const year = computeReportYear(schedule.frequency, now);

          // 4. Générer le rapport consolidé (fusion PDF). Lève si aucune section n'a pu être générée.
          const result = await generateConsolidatedReport(schedule.societyId, schedule.reportTypes, year);

          // 5. Envoyer à chaque destinataire restant. A71 : le courriel ne liste que les sections
          // réellement présentes dans le PDF et signale celles qui ont échoué.
          const reportLabels = result.includedTypes.map(getReportLabel);
          const failedReportLabels = result.failedTypes.map(getReportLabel);
          const frequencyLabel = getFrequencyLabel(schedule.frequency);

          for (const recipient of known.pending) {
            const normalized = normalizeRecipient(recipient);
            const outcome = await deliverEmail(
              "cron/send-reports.send-failed",
              () =>
                sendConsolidatedReportEmail({
                  to: recipient,
                  scheduleName: schedule.name,
                  frequencyLabel,
                  reportLabels,
                  failedReportLabels,
                  societyName: schedule.society.name,
                  attachment: { filename: result.filename, content: result.buffer },
                  proofContext: { societyId: schedule.societyId, entityType: REPORT_SCHEDULE_PROOF_ENTITY, entityId },
                  // Clé stable : une reprise du même envoi n'est pas réexpédiée par Resend (24 h).
                  idempotencyKey: `report:${schedule.id}:${periodKey}:${normalized}`,
                }),
              { ...context, recipient }
            );
            if (outcome.ok) {
              delivered++;
              emailsSent++;
            } else if (outcome.uncertain) {
              // Réponse perdue : compté comme remis (décision du 16/12/2026), jamais renvoyé.
              delivered++;
              emailsAlreadySent++;
              uncertain.push(normalized);
            } else {
              failed++;
              emailsFailed++;
            }
          }
        }

        if (uncertain.length > 0) {
          reportError(
            "cron/send-reports.uncertain-delivery",
            new Error("Envoi d'un rapport programmé sans confirmation de la messagerie : non renvoyé, à vérifier"),
            { ...context, periodKey, recipients: uncertain }
          );
        }
        if (known.rejected.length > 0) {
          reportError(
            "cron/send-reports.rejected-recipients",
            new Error("Rapport programmé rejeté par le serveur du destinataire : non renvoyé dans la période, adresse à vérifier"),
            { ...context, periodKey, recipients: known.rejected }
          );
        }

        // 6. A70 (17/12/2026) : la planification n'avance que si au moins un destinataire a
        // reçu le rapport ; sinon la réservation est levée et l'échéance retentée.
        if (delivered === 0) {
          if (known.rejected.length > 0 && known.pending.length === 0) {
            // A444 : seuls des rejets connus, rien à retenter dans la période — l'échéance
            // passe à la période suivante SANS dater de dernier envoi (aucune réussite).
            await prisma.reportSchedule.updateMany({
              where: { id: schedule.id, nextRunAt: claimUntil },
              data: { nextRunAt: computeNextRunAt(schedule.frequency, now) },
            });
          } else {
            await release();
          }
          errors++;
          continue;
        }
        const advance = (where: { id: string; nextRunAt: Date; isActive?: boolean }) =>
          prisma.reportSchedule.updateMany({
            where,
            data: { lastSentAt: now, nextRunAt: computeNextRunAt(schedule.frequency, now) },
          });
        const advanced = await advance({ id: schedule.id, nextRunAt: claimUntil, isActive: true });
        if (advanced.count === 0) {
          changedDuringSend++;
          // A446 : planification désactivée pendant l'envoi — le rapport est parti, le dernier
          // envoi est daté (vrai), mais le fait est signalé. Supprimée ou fréquence modifiée :
          // rien n'est écrit, son choix est gardé, signalé aussi.
          const paused = await advance({ id: schedule.id, nextRunAt: claimUntil });
          reportError(
            paused.count > 0 ? "cron/send-reports.schedule-paused-during-send" : "cron/send-reports.schedule-changed",
            new Error(
              paused.count > 0
                ? "Planification désactivée pendant l'envoi : rapport déjà parti, dernier envoi daté"
                : "Planification supprimée ou modifiée pendant l'envoi : rapport déjà parti"
            ),
            context
          );
        }
        sent++;
        // A445 : un destinataire refusé ou rejeté rend la planification partielle (bilan de la
        // tâche 207 « partial »), même si elle avance dès un envoi accepté (A70).
        if (failed > 0 || known.rejected.length > 0) partial++;
      } catch (scheduleError) {
        // Génération ou enregistrement impossible : réservation levée, erreur signalée. Une
        // reprise ne renvoie pas le rapport aux destinataires déjà servis (preuves d'envoi).
        errors++;
        reportError("cron/send-reports.schedule-failed", scheduleError, context);
        await release();
      }
    }

    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts). A445 : une
    // planification partielle compte à la fois comme réussite et comme échec.
    return cronJsonResponse(
      {
        total: dueSchedules.length,
        sent,
        errors,
        skipped,
        partial,
        changedDuringSend,
        emailsSent,
        emailsFailed,
        emailsAlreadySent,
        emailsRejected,
        datarooms,
      },
      { succeeded: sent + roomCounts.succeeded, failed: errors + partial + roomCounts.failed }
    );
  } catch (error) {
    console.error("[send-reports] Erreur globale:", error);
    // La panne des rapports consolidés est un échec ; les datarooms déjà traitées
    // restent comptées (issue partielle si elles ont été envoyées).
    const roomCounts = datarooms === undefined ? { succeeded: 0, failed: 0 } : dataroomCounts(datarooms);
    return cronJsonResponse(
      { error: error instanceof Error ? error.message : String(error), datarooms: datarooms ?? null },
      { succeeded: roomCounts.succeeded, failed: roomCounts.failed + 1 }
    );
  }
}
