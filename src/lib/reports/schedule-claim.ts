/**
 * Échéance d'origine d'une réservation d'envoi (relecture R18, 17/12/2026).
 *
 * Pour écarter un passage concurrent, la tâche `send-reports` réserve une échéance en
 * écrivant `nextRunAt = heure du passage + 6 h` (A362). Si la fonction s'arrête juste
 * après (expiration du délai d'exécution), la reprise lisait cette valeur comme
 * échéance : un rattrapage réservé le 01/01 (échéance du 01/12) devenait janvier et
 * décembre était perdu. Avant chaque réservation, la tâche note donc l'échéance d'origine
 * dans le journal d'audit, sous une entité TECHNIQUE (`REPORT_SCHEDULE_CLAIM_ENTITY`,
 * masquée du journal des sociétés : `TECHNICAL_AUDIT_ENTITIES`, purgée au bout d'un an
 * comme le reste) ; à la reprise, une échéance égale à une réservation notée retrouve
 * son échéance d'origine (clé de période, exercice, levée). Pas de changement de schéma.
 *
 * Limite : si la note ne peut pas être écrite ou relue (panne de la base à cet instant),
 * l'ancien comportement s'applique (échéance lue) ; l'incident est signalé.
 */
import { prisma } from "@/lib/prisma";
import { reportError } from "@/lib/non-blocking-log";

export const REPORT_SCHEDULE_CLAIM_ENTITY = "ReportScheduleClaim";

type ScheduleRef = { id: string; societyId: string; nextRunAt: Date };

/** Note l'échéance d'origine `dueDate` d'une réservation jusqu'à `claimUntil` (AVANT la réservation). */
export async function recordScheduleClaim(schedule: ScheduleRef, claimUntil: Date, dueDate: Date): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        societyId: schedule.societyId,
        action: "UPDATE",
        entity: REPORT_SCHEDULE_CLAIM_ENTITY,
        entityId: schedule.id,
        details: { claimUntil: claimUntil.toISOString(), dueDate: dueDate.toISOString() },
      },
    });
  } catch (error) {
    reportError("cron/send-reports.claim-note-failed", error, { scheduleId: schedule.id });
  }
}

/**
 * Échéance d'origine de `schedule.nextRunAt` : si cette valeur est une réservation notée
 * (reprise après un arrêt de la tâche), l'échéance notée ; sinon `nextRunAt` lui-même.
 */
export async function resolveScheduleDueDate(schedule: ScheduleRef): Promise<Date> {
  try {
    const notes = await prisma.auditLog.findMany({
      where: {
        societyId: schedule.societyId,
        entity: REPORT_SCHEDULE_CLAIM_ENTITY,
        entityId: schedule.id,
        details: { path: ["claimUntil"], equals: schedule.nextRunAt.toISOString() },
      },
      orderBy: { createdAt: "desc" },
      take: 1,
      select: { details: true },
    });
    const details = notes?.[0]?.details as { dueDate?: unknown } | null | undefined;
    const due = typeof details?.dueDate === "string" ? new Date(details.dueDate) : null;
    return due && !Number.isNaN(due.getTime()) ? due : schedule.nextRunAt;
  } catch (error) {
    reportError("cron/send-reports.claim-note-unreadable", error, { scheduleId: schedule.id });
    return schedule.nextRunAt;
  }
}
