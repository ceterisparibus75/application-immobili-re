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
import {
  reserveWorkflowRun,
  runReservedWorkflow,
  WorkflowFinalizationError,
  WorkflowInterruption,
  WorkflowLeaseLostError,
} from "@/lib/workflow-engine";
import { reportError } from "@/lib/non-blocking-log";
import {
  manualRunMessage,
  RUN_INTERRUPTED_MESSAGE,
  RUN_PENDING_MESSAGE,
  RUN_WORKFLOW_DELETED_DURING_MESSAGE,
  RUN_WORKFLOW_DELETED_MESSAGE,
  withFinalizationPendingNote,
} from "@/lib/workflow-run-progress";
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
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });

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
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });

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
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "delete" });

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
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });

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

/** Journal et rafraîchissement après une exécution manuelle : jamais d'exception (A316). */
async function afterManualRun(societyId: string, userId: string, runId: string, workflowId: string): Promise<void> {
  try {
    await createAuditLog({ societyId, userId, action: "CREATE", entity: "WorkflowRun", entityId: runId });
  } catch (error) {
    reportError("actions/workflow.audit-after-run", error, { societyId, workflowId, runId });
  }
  revalidateQuietly(societyId, workflowId, runId);
}

function revalidateQuietly(societyId: string, workflowId: string, runId?: string): void {
  try {
    revalidatePath("/workflows");
  } catch (error) {
    reportError("actions/workflow.revalidate-after-run", error, { societyId, workflowId, runId });
  }
}

export async function runWorkflow(
  societyId: string,
  workflowId: string
): Promise<ActionResult<{ runId: string; actionsPerformed: boolean; message: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });

    const workflow = await prisma.workflow.findFirst({
      where: { id: workflowId, societyId },
    });
    if (!workflow) return { success: false, error: "Workflow introuvable" };

    // Réservation avec progression (A290) : une interruption est reprise ou clôturée
    // par la tâche run-workflows au lieu de laisser l'exécution « En cours ».
    // Revue A302 + A315 : refusée si une exécution du workflow est RUNNING (une relance
    // servirait une seconde fois les destinataires déjà servis) ; la lecture et la
    // création sont faites sous le verrou du workflow, donc deux lancements simultanés
    // (deux onglets, deux sessions) n'en créent qu'un. Le verrou est libéré avant les étapes.
    const steps = (workflow.steps as WorkflowStep[]) ?? [];
    const progress = newWorkflowRunProgress({ societyId, triggeredBy: context.userId }, steps, new Date());
    const reservation = await reserveWorkflowRun(workflowId, progress, { refuseIfRunning: true });
    if (reservation.status === "missing") return { success: false, error: RUN_WORKFLOW_DELETED_MESSAGE };
    if (reservation.status !== "reserved") return { success: false, error: RUN_PENDING_MESSAGE };
    const run = reservation.run;

    let outcome: Awaited<ReturnType<typeof runReservedWorkflow>>;
    let finalizationPending = false;
    try {
      outcome = await runReservedWorkflow({ id: run.id, workflowId, lease: new Date(progress.firstStartedAt) }, progress);
    } catch (error) {
      // A316 : étapes terminées mais clôture (exécution + compteurs) non enregistrée. Le
      // résultat réel est annoncé ; l'exécution reste RUNNING (relance refusée) et la
      // reprise la clôture sans rien refaire.
      if (!(error instanceof WorkflowFinalizationError)) throw error;
      reportError("actions/workflow.finalization-pending", error, { societyId, workflowId, runId: run.id });
      outcome = error.outcome;
      finalizationPending = true;
    }
    const hasFailed = outcome.status === "FAILED";

    // Après les effets, la journalisation et le rafraîchissement ne changent jamais l'issue
    // annoncée (A316) : une erreur ici ferait croire à un échec et provoquerait une relance.
    await afterManualRun(societyId, context.userId, run.id, workflowId);

    if (hasFailed) {
      const failure = outcome.error || "Échec du workflow";
      return { success: false, error: finalizationPending ? withFinalizationPendingNote(failure) : failure };
    }
    // A303 : une exécution sans erreur n'est un succès « avec actions » que si une action a
    // réellement eu lieu.
    const actionsPerformed = workflowRunPerformedActions(progress.plan, outcome.results);
    const triggerType = (workflow.trigger as { type?: string } | null)?.type;
    const message = manualRunMessage(actionsPerformed, outcome.results, triggerType);
    return {
      success: true,
      data: {
        runId: run.id,
        actionsPerformed,
        message: finalizationPending ? withFinalizationPendingNote(message) : message,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof WorkflowLeaseLostError) {
      // Revue de A316 : exécution disparue = workflow supprimé pendant l'exécution (suppression
      // en cascade) ; rien ne sera repris. Sinon, reprise par run-workflows (cas ci-dessous).
      const stillThere = await prisma.workflow.findFirst({ where: { id: workflowId, societyId }, select: { id: true } }).catch(() => ({ id: workflowId }));
      if (!stillThere) {
        revalidateQuietly(societyId, workflowId);
        return { success: false, error: RUN_WORKFLOW_DELETED_DURING_MESSAGE };
      }
    }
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
