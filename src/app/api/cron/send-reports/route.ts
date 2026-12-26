import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  generateConsolidatedReport,
  computeNextRunAt,
  nextRunAfterSend,
  computeReportYear,
  getReportLabel,
  getFrequencyLabel,
  reportSchedulePeriodKey,
  reportScheduleFileLabel,
  REPORT_SCHEDULE_PROOF_ENTITY,
} from "@/lib/reports/consolidated";
import { classifyRecipientProofs, normalizeRecipient } from "@/lib/report-delivery-proofs";
import { REPORT_NOTHING_TO_REPORT_EVENT, SCHEDULE_CLAIM_MS } from "@/lib/reports/schedule-sending";
import { createAuditLog } from "@/lib/audit";
import { recordScheduleClaim, resolveScheduleDueDate } from "@/lib/reports/schedule-claim";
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

/**
 * A564 (16/12/2026) : une société supprimée (suppression logique, `isActive = false`) ou
 * de démonstration n'envoie plus aucun rapport. Relue avant la génération et avant
 * chaque destinataire : une suppression pendant le passage arrête les envois restants.
 */
async function isSocietyActiveForReports(societyId: string): Promise<boolean> {
  const society = await prisma.society.findUnique({
    where: { id: societyId },
    select: { isActive: true, isDemo: true },
  });
  return !!society && society.isActive && !society.isDemo;
}

/*
 * Échéance suivante (relecture R17, décision du 17/12/2026 « Les deux périodes ») :
 * `nextRunAfterSend(frequence, échéance traitée, now)` — la période qui suit l'échéance
 * traitée, jamais avant la période en cours. Un rattrapage envoyé à la période suivante
 * laisse la période en cours due (envoyée au passage suivant), sans perte ni doublon.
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

    const reminderFailures = await import("@/lib/dataroom-reminders")
      .then(module => module.sendInvitationReminders(now))
      .catch(error => { reportError("cron/dataroom-reminders", error); return 1; });
    // 0. A267 (16/12/2026) : rapports de consultation programmés des datarooms
    // (`Dataroom.reportSettings`). Un échec ici n'empêche pas les rapports consolidés.
    datarooms = await sendDueDataroomReports(now).catch((dataroomError) => {
      reportError("cron/send-reports.datarooms-failed", dataroomError);
      return null;
    });

    if (datarooms && reminderFailures) datarooms = { ...datarooms, errors: datarooms.errors + reminderFailures };

    // 1. Trouver les planifications actives dont la date d'exécution est atteinte
    const dueSchedules = await prisma.reportSchedule.findMany({
      where: {
        isActive: true,
        nextRunAt: { lte: now },
        // A564 : ni société de démonstration, ni société supprimée (inactive).
        society: { ...NOT_DEMO_SOCIETY, isActive: true },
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
    // A565 : rapports envoyés amputés d'au moins une section, et nombre de sections absentes.
    let incompleteReports = 0;
    let sectionsFailed = 0;
    // A564 : planifications arrêtées parce que la société a été supprimée.
    let societyInactive = 0;
    // Décision du 17/12/2026 : rapports vides non envoyés (« rien à signaler »).
    let nothingToReport = 0;

    for (const schedule of dueSchedules) {
      // 1. A362 : réserver l'échéance AVANT tout envoi (mise à jour conditionnelle sur
      // la valeur lue) : un passage concurrent qui a lu la même échéance n'obtient rien.
      // Clé de période calculée sur l'échéance LUE, avant la réservation : une reprise de
      // la même échéance (réservation levée) retrouve la même clé, même un autre mois.
      // Relecture R18 : échéance d'ORIGINE — une valeur de réservation restée après un arrêt
      // de la tâche retrouve l'échéance notée avant la réservation (`schedule-claim.ts`).
      const dueDate = await resolveScheduleDueDate(schedule);
      const periodKey = reportSchedulePeriodKey(schedule.frequency, dueDate);
      const claimUntil = new Date(now.getTime() + SCHEDULE_CLAIM_MS);
      // Note écrite AVANT la réservation : un arrêt juste après ne perd pas l'échéance.
      await recordScheduleClaim(schedule, claimUntil, dueDate);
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
          .updateMany({ where: { id: schedule.id, nextRunAt: claimUntil }, data: { nextRunAt: dueDate } })
          .catch((releaseError) => reportError("cron/send-reports.release-failed", releaseError, context));

      try {
        // 2. Suivi par destinataire et période (clé stable, échéance lue) : les preuves
        // d'envoi de la période (src/lib/report-delivery-proofs.ts). Un destinataire déjà
        // servi, dont l'envoi est incertain (preuve « en cours d'envoi » restée sans réponse)
        // ou dont l'adresse a été rejetée (A444) n'est jamais relancé dans la période.
        const entityId = `${schedule.id}:${periodKey}`;
        const proofs = await prisma.emailDeliveryProof.findMany({
          where: { entityType: REPORT_SCHEDULE_PROOF_ENTITY, entityId, provider: "resend" },
          select: { recipientEmail: true, status: true, evidence: true },
        });
        const known = classifyRecipientProofs(schedule.recipients, proofs);
        const uncertain = [...known.uncertain];
        let delivered = known.delivered.length + known.uncertain.length;
        let failed = 0;
        let sentNow = 0;
        // A565 : l’envoi peut avoir abouti avant une panne d’avancement.
        // Relire les omissions des envois déjà acceptés ou incertains.
        const served = new Set([...known.delivered, ...known.uncertain]);
        const omissions = new Set<string>();
        for (const proof of proofs) {
          if (!served.has(normalizeRecipient(proof.recipientEmail)) || proof.status === "FAILED" || proof.status === "BOUNCED") continue;
          const evidence = proof.evidence;
          if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) continue;
          const types = evidence.missingSections;
          if (Array.isArray(types)) {
            for (const type of types) if (typeof type === "string") omissions.add(type);
          }
        }
        let missingSections = [...omissions];
        let societyGone = false;
        let emptyReport: string[] | null = null;
        emailsAlreadySent += delivered;
        // A444 : un rejet connu (BOUNCED) n'est ni renvoyé ni compté comme envoyé.
        emailsRejected += known.rejected.length;

        if (known.pending.length > 0 && !(await isSocietyActiveForReports(schedule.societyId))) {
          societyGone = true;
        } else if (known.pending.length > 0) {
          // 3. Exercice du rapport : A563 — tiré de l'échéance LUE (comme la clé de période),
          // jamais de la date du passage. Toute reprise de la même échéance produit le même
          // exercice, la même période et le même nom de fichier.
          const year = computeReportYear(schedule.frequency, dueDate);

          // 4. Générer le rapport consolidé (fusion PDF). Lève si aucune section n'a pu être générée.
          const result = await generateConsolidatedReport(schedule.societyId, schedule.reportTypes, year, {
            periodLabel: reportScheduleFileLabel(schedule.frequency, dueDate),
          });
          missingSections = [...new Set([...omissions, ...result.failedTypes])];

          // Décision du 17/12/2026 : rapport vide → non envoyé. Seulement si personne ne
          // l'a encore reçu pour cette échéance (une reprise complète l'envoi déjà commencé).
          if (result.isEmpty && delivered === 0) {
            emptyReport = result.emptyTypes;
          }

          // 5. Envoyer à chaque destinataire restant. A71 : le courriel ne liste que les sections
          // réellement présentes dans le PDF et signale celles qui ont échoué.
          const reportLabels = result.includedTypes.map(getReportLabel);
          const failedReportLabels = result.failedTypes.map(getReportLabel);
          const frequencyLabel = getFrequencyLabel(schedule.frequency);

          for (const recipient of emptyReport ? [] : known.pending) {
            // A564 : société supprimée pendant le passage → aucun envoi de plus.
            if (!(await isSocietyActiveForReports(schedule.societyId))) {
              societyGone = true;
              break;
            }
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
                  proofContext: {
                    societyId: schedule.societyId,
                    entityType: REPORT_SCHEDULE_PROOF_ENTITY,
                    entityId,
                    ...(result.failedTypes.length ? { evidence: { missingSections: result.failedTypes } } : {}),
                  },
                  // Clé stable : une reprise du même envoi n'est pas réexpédiée par Resend (24 h).
                  idempotencyKey: `report:${schedule.id}:${periodKey}:${normalized}`,
                }),
              { ...context, recipient }
            );
            if (outcome.ok) {
              delivered++;
              sentNow++;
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

        // A564 : société supprimée — la planification est désactivée (même choix que la
        // suppression de la société, `deleteSociety`) et repart de la prochaine échéance
        // (relecture A563 : rétablir l'ancienne aurait fait envoyer, à une réactivation, un
        // exercice passé) ; dernier envoi daté
        // seulement si un rapport est parti dans ce passage. Ni erreur ni partiel : l'arrêt
        // est voulu ; signalé pour la supervision.
        if (societyGone) {
          await prisma.reportSchedule.updateMany({
            where: { id: schedule.id, nextRunAt: claimUntil },
            data: {
              isActive: false,
              nextRunAt: computeNextRunAt(schedule.frequency, now),
              ...(sentNow > 0 ? { lastSentAt: now } : {}),
            },
          });
          societyInactive++;
          if (sentNow > 0) sent++;
          reportError(
            "cron/send-reports.society-inactive",
            new Error("Société supprimée : rapports programmés arrêtés et planification désactivée"),
            { ...context, periodKey, sentBeforeStop: sentNow }
          );
          continue;
        }

        // Décision du 17/12/2026 : rapport vide — rien n'est envoyé, la planification passe
        // à l'échéance suivante SANS dernier envoi, l'historique note « rien à signaler ».
        if (emptyReport) {
          const moveOn = (where: { id: string; nextRunAt: Date; isActive?: boolean }) =>
            prisma.reportSchedule.updateMany({ where, data: { nextRunAt: nextRunAfterSend(schedule.frequency, dueDate, now) } });
          const moved = await moveOn({ id: schedule.id, nextRunAt: claimUntil, isActive: true });
          if (moved.count === 0) {
            // R15 (17/12/2026), comme A446 : mise en pause pendant la génération — seconde
            // écriture sans `isActive`, l'échéance avance quand même (la pause est gardée).
            // Supprimée ou fréquence modifiée : rien n'est écrit ni noté.
            changedDuringSend++;
            const paused = await moveOn({ id: schedule.id, nextRunAt: claimUntil });
            reportError(
              paused.count > 0 ? "cron/send-reports.schedule-paused-during-send" : "cron/send-reports.schedule-changed",
              new Error(
                paused.count > 0
                  ? "Planification désactivée pendant la génération d'un rapport vide : échéance avancée, rien à signaler"
                  : "Planification supprimée ou modifiée pendant la génération d'un rapport vide : rien n'est noté"
              ),
              context
            );
            if (paused.count === 0) continue;
          }
          // Journalisé seulement après l'avancement de l'échéance. `createAuditLog` ne lève
          // pas : un échec d'écriture est seulement journalisé (console), la mention « rien à
          // signaler » manque alors dans l'historique, l'échéance ayant déjà avancé.
          nothingToReport++;
          await createAuditLog({
            societyId: schedule.societyId,
            action: "UPDATE",
            entity: "ReportSchedule",
            entityId: schedule.id,
            details: { event: REPORT_NOTHING_TO_REPORT_EVENT, periodKey, emptySections: emptyReport },
          });
          continue;
        }

        // 6. A70 (17/12/2026) : la planification n'avance que si au moins un destinataire a
        // reçu le rapport ; sinon la réservation est levée et l'échéance retentée.
        if (delivered === 0) {
          if (known.rejected.length > 0 && known.pending.length === 0) {
            // A444 : seuls des rejets connus, rien à retenter dans la période — l'échéance
            // passe à la période suivante SANS dater de dernier envoi (aucune réussite).
            await prisma.reportSchedule.updateMany({
              where: { id: schedule.id, nextRunAt: claimUntil },
              data: { nextRunAt: nextRunAfterSend(schedule.frequency, dueDate, now) },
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
            data: { lastSentAt: now, nextRunAt: nextRunAfterSend(schedule.frequency, dueDate, now) },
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
        // A565 : rapport parti sans une ou plusieurs sections (génération en échec) — signalé
        // et compté partiel ; la planification avance quand même (pas de renvoi aux
        // destinataires déjà servis, les sections manquantes ne sont pas réexpédiées).
        if (missingSections.length > 0) {
          incompleteReports++;
          sectionsFailed += missingSections.length;
          reportError(
            "cron/send-reports.sections-missing",
            new Error("Rapport programmé envoyé sans une ou plusieurs sections (génération en échec)"),
            { ...context, periodKey, missingSections }
          );
        }
        // A445 : un destinataire refusé ou rejeté rend la planification partielle (bilan de la
        // tâche 207 « partial »), même si elle avance dès un envoi accepté (A70). A565 : de même
        // pour un PDF amputé d'une section.
        if (failed > 0 || known.rejected.length > 0 || missingSections.length > 0) partial++;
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
        incompleteReports,
        sectionsFailed,
        societyInactive,
        nothingToReport,
        datarooms,
      },
      { succeeded: sent + nothingToReport + roomCounts.succeeded, failed: errors + partial + roomCounts.failed }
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
