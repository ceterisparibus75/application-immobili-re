import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { generateConsolidatedReport, computeNextRunAt, computeReportYear, getReportLabel, getFrequencyLabel } from "@/lib/reports/consolidated";
import { sendConsolidatedReportEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { deliverEmail } from "@/lib/email-delivery";
import { reportError } from "@/lib/non-blocking-log";
import { sendDueDataroomReports } from "@/lib/dataroom-reports";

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

    // 0. A267 (16/12/2026) : rapports de consultation programmés des datarooms
    // (`Dataroom.reportSettings`). Un échec ici n'empêche pas les rapports consolidés.
    const datarooms = await sendDueDataroomReports(now).catch((dataroomError) => {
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

    if (dueSchedules.length === 0) {
      return NextResponse.json({ success: true, message: "Aucune planification à exécuter", sent: 0, datarooms });
    }

    let sent = 0;
    let errors = 0;
    let emailsSent = 0;
    let emailsFailed = 0;

    for (const schedule of dueSchedules) {
      try {
        // 2. Déterminer l'année du rapport
        const year = computeReportYear(schedule.frequency, now);

        // 3. Générer le rapport consolidé (fusion PDF). Lève si aucune section n'a pu être générée.
        const result = await generateConsolidatedReport(schedule.societyId, schedule.reportTypes, year);

        // 4. Envoyer à chaque destinataire. A71 : le courriel ne liste que les sections
        // réellement présentes dans le PDF et signale celles qui ont échoué.
        const reportLabels = result.includedTypes.map(getReportLabel);
        const failedReportLabels = result.failedTypes.map(getReportLabel);
        const frequencyLabel = getFrequencyLabel(schedule.frequency);
        let delivered = 0;

        for (const recipient of schedule.recipients) {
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
              }),
            { scheduleId: schedule.id, societyId: schedule.societyId, recipient }
          );
          if (outcome.ok) {
            delivered++;
            emailsSent++;
          } else {
            emailsFailed++;
          }
        }

        // 5. A70 (17/12/2026) : la planification n'avance que si au moins un destinataire a
        // reçu le rapport ; sinon elle reste due et sera retentée au prochain passage.
        if (delivered === 0) {
          errors++;
          continue;
        }
        await prisma.reportSchedule.update({
          where: { id: schedule.id },
          data: {
            lastSentAt: now,
            nextRunAt: computeNextRunAt(schedule.frequency, now),
          },
        });
        sent++;
      } catch (scheduleError) {
        // Génération impossible : planification inchangée (retentée au prochain passage), erreur signalée.
        errors++;
        reportError("cron/send-reports.schedule-failed", scheduleError, {
          scheduleId: schedule.id,
          societyId: schedule.societyId,
        });
      }
    }

    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
    return cronJsonResponse(
      {
        total: dueSchedules.length,
        sent,
        errors,
        emailsSent,
        emailsFailed,
        datarooms,
      },
      { succeeded: sent, failed: errors }
    );
  } catch (error) {
    console.error("[send-reports] Erreur globale:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    );
  }
}
