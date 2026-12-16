"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import type { Prisma } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  createWorkflowSchema,
  updateWorkflowSchema,
  type CreateWorkflowInput,
  type UpdateWorkflowInput,
} from "@/validations/workflow";
import { reservedRunData, runReservedWorkflow, WorkflowInterruption } from "@/lib/workflow-engine";
import { reportError } from "@/lib/non-blocking-log";
import { manualRunMessage, RUN_INTERRUPTED_MESSAGE, RUN_PENDING_MESSAGE } from "@/lib/workflow-run-progress";
import { newWorkflowRunProgress, workflowRunPerformedActions, type WorkflowStep } from "@/lib/workflow-run-progress";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";

export async function createWorkflow(
  societyId: string,
  input: CreateWorkflowInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const parsed = createWorkflowSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const { trigger, steps, ...rest } = parsed.data;
    const workflow = await prisma.workflow.create({
      data: {
        societyId,
        ...rest,
        trigger: trigger as unknown as Prisma.InputJsonValue,
        steps: steps as unknown as Prisma.InputJsonValue,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Workflow",
      entityId: workflow.id,
    });

    revalidatePath("/workflows");
    return { success: true, data: { id: workflow.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createWorkflow]", error);
    return { success: false, error: "Erreur lors de la création" };
  }
}

export async function updateWorkflow(
  societyId: string,
  input: UpdateWorkflowInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const parsed = updateWorkflowSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const { id, trigger, steps, ...rest } = parsed.data;
    const updateData: Prisma.WorkflowUpdateInput = { ...rest };
    if (trigger) updateData.trigger = trigger as unknown as Prisma.InputJsonValue;
    if (steps) updateData.steps = steps as unknown as Prisma.InputJsonValue;
    await prisma.workflow.update({ where: { id, societyId }, data: updateData });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Workflow",
      entityId: id,
    });

    revalidatePath("/workflows");
    return { success: true, data: { id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateWorkflow]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function deleteWorkflow(
  societyId: string,
  workflowId: string
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    await prisma.workflow.delete({ where: { id: workflowId, societyId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Workflow",
      entityId: workflowId,
    });

    revalidatePath("/workflows");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteWorkflow]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

export async function toggleWorkflow(
  societyId: string,
  workflowId: string,
  isActive: boolean
): Promise<ActionResult<void>> {
  try {
    await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    await prisma.workflow.update({
      where: { id: workflowId, societyId },
      data: { isActive },
    });

    revalidatePath("/workflows");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[toggleWorkflow]", error);
    return { success: false, error: "Erreur lors du changement d'état" };
  }
}

export async function runWorkflow(
  societyId: string,
  workflowId: string
): Promise<ActionResult<{ runId: string; actionsPerformed: boolean; message: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const workflow = await prisma.workflow.findFirst({
      where: { id: workflowId, societyId },
    });
    if (!workflow) return { success: false, error: "Workflow introuvable" };

    // Revue A302 : une exécution en cours ou interrompue sera reprise par run-workflows ;
    // la relancer servirait une seconde fois les destinataires déjà servis.
    const pending = await prisma.workflowRun.findFirst({
      where: { workflowId, status: "RUNNING" },
      select: { id: true },
    });
    if (pending) return { success: false, error: RUN_PENDING_MESSAGE };

    // Réservation avec progression (A290) : une interruption est reprise ou clôturée
    // par la tâche run-workflows au lieu de laisser l'exécution « En cours ».
    const steps = (workflow.steps as WorkflowStep[]) ?? [];
    const progress = newWorkflowRunProgress({ societyId, triggeredBy: context.userId }, steps, new Date());
    const run = await prisma.workflowRun.create({ data: reservedRunData(workflowId, progress) });

    const outcome = await runReservedWorkflow({ id: run.id, workflowId, lease: new Date(progress.firstStartedAt) }, progress);
    const hasFailed = outcome.status === "FAILED";

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "WorkflowRun",
      entityId: run.id,
    });

    revalidatePath("/workflows");
    if (hasFailed) {
      return { success: false, error: outcome.error || "Échec du workflow" };
    }
    // A303 : une exécution sans erreur n'est un succès « avec actions » que si une action a
    // réellement eu lieu.
    const actionsPerformed = workflowRunPerformedActions(progress.plan, outcome.results);
    const triggerType = (workflow.trigger as { type?: string } | null)?.type;
    return {
      success: true,
      data: {
        runId: run.id,
        actionsPerformed,
        message: manualRunMessage(actionsPerformed, outcome.results, triggerType),
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof WorkflowInterruption) {
      // Exécution restée RUNNING : reprise sans doublon par run-workflows (A290/A302).
      reportError("actions/workflow.run-interrupted", error, { societyId, workflowId });
      revalidatePath("/workflows");
      return { success: false, error: RUN_INTERRUPTED_MESSAGE };
    }
    console.error("[runWorkflow]", error);
    return { success: false, error: "Erreur lors de l'exécution" };
  }
}
