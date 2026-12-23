"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  createReportScheduleSchema,
  updateReportScheduleSchema,
  type CreateReportScheduleInput,
  type UpdateReportScheduleInput,
} from "@/validations/report";
import { computeNextRunAt, reactivationRunAt } from "@/lib/reports/consolidated";
import { classifyRecipientProofs, REPORT_SCHEDULE_PROOF_ENTITY } from "@/lib/report-delivery-proofs";
import { REPORT_NOTHING_TO_REPORT_EVENT } from "@/lib/reports/schedule-sending";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";

// ── Liste des planifications ───────────────────────────────────

export async function getReportSchedules(
  societyId: string
): Promise<ActionResult<{ schedules: Array<{
  id: string;
  name: string;
  frequency: string;
  reportTypes: string[];
  recipients: string[];
  isActive: boolean;
  lastSentAt: Date | null;
  nextRunAt: Date;
  createdBy: { name: string | null; email: string };
  createdAt: Date;
  /** A444 : adresses rejetées par le serveur du destinataire lors de la dernière période envoyée. */
  knownRejections: string[];
  /** Décision du 17/12/2026 : dernier passage « rien à signaler » (rapport vide non envoyé). */
  lastNothingToReportAt: Date | null;
}> }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "rapports", permission: "read" });

    const schedules = await prisma.reportSchedule.findMany({
      where: { societyId },
      include: { createdBy: { select: { name: true, email: true } } },
      orderBy: { createdAt: "desc" },
    });
    const ids = schedules.map((s) => s.id);
    const [rejections, nothingToReport] = await Promise.all([
      knownRejectionsBySchedule(societyId, ids),
      lastNothingToReportBySchedule(societyId, ids),
    ]);

    return {
      success: true,
      data: {
        schedules: schedules.map((s) => ({
          ...s,
          knownRejections: rejections.get(s.id) ?? [],
          lastNothingToReportAt: nothingToReport.get(s.id) ?? null,
        })),
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getReportSchedules]", error);
    return { success: false, error: "Erreur lors du chargement des planifications" };
  }
}

/**
 * Rejets connus de la dernière période envoyée de chaque planification (A444, 16/12/2026) :
 * preuves d'envoi `REPORT_SCHEDULE` de la période la plus récente (`entityId`
 * `<planification>:<période>`), classées par `classifyRecipientProofs`. Information
 * d'affichage : une panne de lecture n'empêche pas la liste (aucun rejet affiché).
 */
async function knownRejectionsBySchedule(societyId: string, scheduleIds: string[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (scheduleIds.length === 0) return result;
  try {
    const latest = await prisma.emailDeliveryProof.findMany({
      where: { societyId, entityType: REPORT_SCHEDULE_PROOF_ENTITY, entityId: { not: null } },
      orderBy: { createdAt: "desc" },
      distinct: ["entityId"],
      select: { entityId: true },
      take: 500,
    });
    const latestPeriod = new Map<string, string>();
    for (const { entityId } of latest ?? []) {
      const scheduleId = entityId?.split(":")[0];
      if (entityId && scheduleId && scheduleIds.includes(scheduleId) && !latestPeriod.has(scheduleId)) {
        latestPeriod.set(scheduleId, entityId);
      }
    }
    if (latestPeriod.size === 0) return result;
    const proofs = await prisma.emailDeliveryProof.findMany({
      where: { societyId, entityType: REPORT_SCHEDULE_PROOF_ENTITY, entityId: { in: [...latestPeriod.values()] } },
      select: { entityId: true, recipientEmail: true, status: true },
    });
    for (const [scheduleId, entityId] of latestPeriod) {
      const periodProofs = (proofs ?? []).filter((proof) => proof.entityId === entityId);
      const { rejected } = classifyRecipientProofs(periodProofs.map((p) => p.recipientEmail), periodProofs);
      if (rejected.length > 0) result.set(scheduleId, rejected);
    }
  } catch (error) {
    console.error("[getReportSchedules] rejets connus", error);
  }
  return result;
}

/**
 * Dernier passage « rien à signaler » de chaque planification (décision du 17/12/2026 :
 * rapport vide non envoyé, noté dans le journal d'audit). Information d'affichage : une
 * panne de lecture n'empêche pas la liste.
 */
async function lastNothingToReportBySchedule(societyId: string, scheduleIds: string[]): Promise<Map<string, Date>> {
  const result = new Map<string, Date>();
  if (scheduleIds.length === 0) return result;
  try {
    const logs = await prisma.auditLog.findMany({
      where: {
        societyId,
        entity: "ReportSchedule",
        entityId: { in: scheduleIds },
        details: { path: ["event"], equals: REPORT_NOTHING_TO_REPORT_EVENT },
      },
      orderBy: { createdAt: "desc" },
      distinct: ["entityId"],
      select: { entityId: true, createdAt: true },
    });
    for (const log of logs ?? []) result.set(log.entityId, log.createdAt);
  } catch (error) {
    console.error("[getReportSchedules] rien à signaler", error);
  }
  return result;
}

// ── Création ───────────────────────────────────────────────────

export async function createReportSchedule(
  societyId: string,
  input: CreateReportScheduleInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "rapports", permission: "write" });

    const parsed = createReportScheduleSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const nextRunAt = computeNextRunAt(parsed.data.frequency);

    const schedule = await prisma.reportSchedule.create({
      data: {
        societyId,
        createdById: context.userId,
        name: parsed.data.name,
        frequency: parsed.data.frequency,
        reportTypes: parsed.data.reportTypes,
        recipients: parsed.data.recipients,
        nextRunAt,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "ReportSchedule",
      entityId: schedule.id,
      details: { name: schedule.name, frequency: schedule.frequency, recipients: schedule.recipients },
    });

    revalidatePath("/rapports/planification");
    return { success: true, data: { id: schedule.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createReportSchedule]", error);
    return { success: false, error: "Erreur lors de la création de la planification" };
  }
}

// ── Mise à jour ────────────────────────────────────────────────

export async function updateReportSchedule(
  societyId: string,
  input: UpdateReportScheduleInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "rapports", permission: "write" });

    const parsed = updateReportScheduleSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const { id, ...data } = parsed.data;

    // Recalculer nextRunAt si la fréquence change
    const updateData: Record<string, unknown> = { ...data };
    if (data.frequency) {
      updateData.nextRunAt = computeNextRunAt(data.frequency);
    } else if (data.isActive === true) {
      // Réactivation — décision du 17/12/2026 « Rattraper la période » (`reactivationRunAt`) :
      // échéance manquée de la période en cours gardée (rapport au passage suivant),
      // périodes antérieures sautées (relecture A563 : jamais l'exercice d'une ancienne
      // échéance). Une planification déjà active garde son échéance due.
      const readSchedule = () =>
        prisma.reportSchedule.findFirst({
          where: { id, societyId },
          select: { frequency: true, isActive: true, nextRunAt: true },
        });
      const current = await readSchedule();
      if (current && current.isActive && Object.entries(data).every(([key, value]) => key === "isActive" || value === undefined)) {
        // Relecture R19 : second clic arrivé après la fin du premier — déjà active, seule
        // la réactivation était demandée : rien n'est écrit, rien n'est journalisé.
        return { success: true };
      }
      if (current && !current.isActive) {
        // Écriture conditionnelle sur l'état lu : une modification concurrente n'est pas
        // écrasée. Relecture R17 : en cas d'échec, relecture et un second essai — double
        // clic (déjà active : réussite) ou fin d'un envoi réservé (échéance avancée par la
        // tâche : rattrapage recalculé sur la nouvelle échéance).
        let seen: { frequency: string; isActive: boolean; nextRunAt: Date } | null = current;
        let done = false;
        for (let attempt = 0; attempt < 2 && seen && !seen.isActive && !done; attempt++) {
          const data: Record<string, unknown> = { ...updateData };
          const catchUp = reactivationRunAt(seen.frequency, seen.nextRunAt);
          if (catchUp) data.nextRunAt = catchUp;
          const reactivated = await prisma.reportSchedule.updateMany({
            where: { id, societyId, isActive: false, nextRunAt: seen.nextRunAt },
            data,
          });
          done = reactivated.count > 0;
          if (!done) seen = await readSchedule();
        }
        if (!done && !(seen && seen.isActive)) {
          return { success: false, error: "La planification a été modifiée entre-temps. Rechargez la page puis réessayez." };
        }
        if (!done) {
          // Relecture R18 : déjà active (double clic) — rien n'a changé, rien n'est journalisé.
          return { success: true };
        }
        await createAuditLog({
          societyId,
          userId: context.userId,
          action: "UPDATE",
          entity: "ReportSchedule",
          entityId: id,
          details: data,
        });
        revalidatePath("/rapports/planification");
        return { success: true };
      }
    }

    await prisma.reportSchedule.update({
      where: { id, societyId },
      data: updateData,
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "ReportSchedule",
      entityId: id,
      details: data,
    });

    revalidatePath("/rapports/planification");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateReportSchedule]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

// ── Suppression ────────────────────────────────────────────────

export async function deleteReportSchedule(
  societyId: string,
  scheduleId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "rapports", permission: "delete" });

    await prisma.reportSchedule.delete({
      where: { id: scheduleId, societyId },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "ReportSchedule",
      entityId: scheduleId,
    });

    revalidatePath("/rapports/planification");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteReportSchedule]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

// ── Activation / Désactivation ─────────────────────────────────

export async function toggleReportSchedule(
  societyId: string,
  scheduleId: string,
  isActive: boolean
): Promise<ActionResult> {
  return updateReportSchedule(societyId, { id: scheduleId, isActive });
}
