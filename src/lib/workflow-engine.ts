import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { executeWorkflowSteps, WorkflowInterruption } from "@/lib/workflow-steps";
import {
  newWorkflowRunProgress,
  workflowRunOutcome,
  type StepResult,
  type WorkflowContext,
  type WorkflowRunProgress,
  type WorkflowStep,
} from "@/lib/workflow-run-progress";

export { executeWorkflowSteps, WorkflowInterruption } from "@/lib/workflow-steps";
export type { ExecuteWorkflowStepsOptions } from "@/lib/workflow-steps";
export type { StepResult, WorkflowContext, WorkflowStep } from "@/lib/workflow-run-progress";

// ─── Exécution réservée avec progression (audit A290, 16/12/2026) ────────────

/** Données de création d'une exécution : la progression (contexte, étapes figées) est écrite avec la réservation. */
export function reservedRunData(workflowId: string, progress: WorkflowRunProgress, id?: string) {
  return {
    ...(id ? { id } : {}),
    workflowId,
    triggeredBy: progress.context.triggeredBy ?? "system",
    status: "RUNNING" as const,
    startedAt: new Date(progress.firstStartedAt),
    stepResults: progress as never,
  };
}

/** Client Prisma ou transaction (écritures conditionnelles d'une exécution). */
type RunDb = Pick<Prisma.TransactionClient, "workflowRun">;

/**
 * Bail perdu (revue de A290) : l'exécution a été reprise par un autre passage (startedAt
 * changé) ou clôturée. L'exécution d'origine s'arrête sans aucun effet supplémentaire.
 */
export class WorkflowLeaseLostError extends WorkflowInterruption {
  constructor(runId: string) {
    super(`Exécution ${runId} reprise par un autre passage : arrêtée sans effet`);
    this.name = "WorkflowLeaseLostError";
  }
}

function isRecordNotFound(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "P2025";
}

/**
 * Écrit la progression tant que l'exécution est RUNNING ET que le bail (startedAt) est
 * celui de l'appelant ; sinon WorkflowLeaseLostError, aucune écriture.
 */
export async function writeWorkflowRunProgress(
  runId: string,
  lease: Date,
  progress: WorkflowRunProgress,
  db: RunDb = prisma
): Promise<void> {
  try {
    await db.workflowRun.update({
      where: { id: runId, status: "RUNNING", startedAt: lease },
      data: { stepResults: progress as never },
    });
  } catch (error) {
    if (isRecordNotFound(error)) throw new WorkflowLeaseLostError(runId);
    throw error;
  }
}

/**
 * Clôture une exécution (COMPLETED ou FAILED) puis met à jour les compteurs du workflow.
 * Écriture conditionnelle sur le statut RUNNING et le bail : une exécution reprise ou déjà
 * clôturée n'est pas réécrite et les compteurs ne sont jamais incrémentés deux fois.
 */
export async function finalizeWorkflowRun(
  runId: string,
  workflowId: string,
  progress: WorkflowRunProgress,
  lease: Date,
  now: Date = new Date()
): Promise<{ status: "COMPLETED" | "FAILED"; error?: string; results: StepResult[] }> {
  const outcome = workflowRunOutcome(progress.results);
  try {
    await prisma.workflowRun.update({
      where: { id: runId, status: "RUNNING", startedAt: lease },
      data: {
        status: outcome.status,
        completedAt: now,
        stepResults: progress as never,
        ...(outcome.error ? { error: outcome.error } : {}),
      },
    });
  } catch (error) {
    if (isRecordNotFound(error)) throw new WorkflowLeaseLostError(runId);
    throw error;
  }
  await prisma.workflow.update({
    where: { id: workflowId },
    data: { lastRunAt: now, runCount: { increment: 1 } },
  });
  return { ...outcome, results: progress.results };
}

/**
 * Exécute une exécution déjà réservée (WorkflowRun RUNNING créé avec `reservedRunData`) :
 * progression écrite avant et après chaque étape, chaque destinataire d'une diffusion
 * enregistré dans la même transaction que sa notification (A302), puis clôture. `lease` =
 * startedAt posé par la réservation ou par la prise de main de la reprise : toute écriture
 * l'exige. Une panne d'écriture remonte (WorkflowInterruption) et laisse l'exécution
 * RUNNING : la tâche run-workflows la reprend après WORKFLOW_RUN_STALE_MS
 * (src/lib/workflow-run-recovery.ts).
 */
export async function runReservedWorkflow(
  run: { id: string; workflowId: string; lease: Date },
  progress: WorkflowRunProgress
): Promise<{ status: "COMPLETED" | "FAILED"; error?: string; results: StepResult[] }> {
  const results = await executeWorkflowSteps(progress.plan, progress.context, {
    previous: progress.results,
    onProgress: (current) => writeWorkflowRunProgress(run.id, run.lease, { ...progress, results: current }),
    onDelivery: (current, effect) =>
      prisma.$transaction(async (tx) => {
        await effect(tx);
        await writeWorkflowRunProgress(run.id, run.lease, { ...progress, results: current }, tx);
      }, { maxWait: 10_000, timeout: 15_000 }),
  });
  return finalizeWorkflowRun(run.id, run.workflowId, { ...progress, results }, run.lease);
}

// ─── Déclenchement par événement ─────────────────────────────────────────────

export type TriggerEventWorkflowsResult = {
  /** true si chaque workflow concerné a bien une exécution réservée (nouvelle ou déjà existante). */
  ok: boolean;
  matched: number;
  started: number;
  /** Exécutions déjà réservées pour la même clé (rejeu sans doublon). */
  alreadyStarted: number;
  failed: number;
};

function isUniqueViolation(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "P2002";
}

/**
 * Recherche et exécute tous les workflows actifs de la société déclenchés
 * par l'événement donné. Ne lève jamais (appel possible en `void` depuis
 * les server actions).
 *
 * `idempotencyKey` (A291) : l'identifiant de l'exécution devient
 * `event-<clé>-<workflow>` ; un rejeu avec la même clé trouve la réservation
 * existante (P2002) et n'exécute rien une seconde fois.
 *
 * @example
 *   void triggerEventWorkflows("invoice.paid", { societyId, entityId: invoice.id, entityData: { amount: invoice.total } })
 */
export async function triggerEventWorkflows(
  event: string,
  ctx: Omit<WorkflowContext, "event">,
  options: { idempotencyKey?: string } = {}
): Promise<TriggerEventWorkflowsResult> {
  const result: TriggerEventWorkflowsResult = { ok: true, matched: 0, started: 0, alreadyStarted: 0, failed: 0 };
  try {
    const workflows = await prisma.workflow.findMany({
      where: {
        societyId: ctx.societyId, isActive: true,
        trigger: { path: ["config", "event"], equals: event },
      },
    });

    const matching = workflows.filter((wf) => {
      const trigger = wf.trigger as { type: string; config?: { event?: string } };
      return trigger?.type === "event" && trigger.config?.event === event;
    });
    result.matched = matching.length;

    for (const wf of matching) {
      const steps = (wf.steps as WorkflowStep[]) ?? [];
      const fullCtx: WorkflowContext = { ...ctx, event };
      const runId = options.idempotencyKey ? `event-${options.idempotencyKey}-${wf.id}` : undefined;
      const progress = newWorkflowRunProgress(fullCtx, steps, new Date());
      let run: { id: string } | null;
      try {
        run = await prisma.workflowRun.create({ data: reservedRunData(wf.id, progress, runId) });
      } catch (error) {
        if (runId && isUniqueViolation(error)) {
          result.alreadyStarted++;
          continue;
        }
        result.failed++;
        result.ok = false;
        console.error("[workflow event] réservation impossible", wf.id, error);
        continue;
      }
      result.started++;
      try {
        await runReservedWorkflow({ id: run.id, workflowId: wf.id, lease: new Date(progress.firstStartedAt) }, progress);
      } catch (error) {
        // Exécution réservée : une panne laisse la réservation RUNNING, reprise par run-workflows.
        console.error("[workflow event]", wf.id, error);
      }
    }
  } catch (err) {
    result.ok = false;
    result.failed++;
    console.error("[triggerEventWorkflows]", event, err);
  }
  return result;
}
