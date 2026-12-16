import { prisma } from "@/lib/prisma";
import { executeWorkflowSteps } from "@/lib/workflow-steps";
import {
  newWorkflowRunProgress,
  workflowRunOutcome,
  type StepResult,
  type WorkflowContext,
  type WorkflowRunProgress,
  type WorkflowStep,
} from "@/lib/workflow-run-progress";

export { executeWorkflowSteps } from "@/lib/workflow-steps";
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

/** Écrit la progression tant que l'exécution est encore RUNNING (sinon P2025 : elle a été reprise ou clôturée). */
export async function writeWorkflowRunProgress(runId: string, progress: WorkflowRunProgress): Promise<void> {
  await prisma.workflowRun.update({
    where: { id: runId, status: "RUNNING" },
    data: { stepResults: progress as never },
  });
}

/**
 * Clôture une exécution (COMPLETED ou FAILED) puis met à jour les compteurs du workflow.
 * Écriture conditionnelle sur le statut RUNNING : une exécution déjà clôturée n'est pas
 * réécrite et les compteurs ne sont jamais incrémentés deux fois.
 */
export async function finalizeWorkflowRun(
  runId: string,
  workflowId: string,
  progress: WorkflowRunProgress,
  now: Date = new Date()
): Promise<{ status: "COMPLETED" | "FAILED"; error?: string; results: StepResult[] }> {
  const outcome = workflowRunOutcome(progress.results);
  await prisma.workflowRun.update({
    where: { id: runId, status: "RUNNING" },
    data: {
      status: outcome.status,
      completedAt: now,
      stepResults: progress as never,
      ...(outcome.error ? { error: outcome.error } : {}),
    },
  });
  await prisma.workflow.update({
    where: { id: workflowId },
    data: { lastRunAt: now, runCount: { increment: 1 } },
  });
  return { ...outcome, results: progress.results };
}

/**
 * Exécute une exécution déjà réservée (WorkflowRun RUNNING créé avec `reservedRunData`) :
 * progression écrite avant et après chaque étape, puis clôture. Une panne d'écriture
 * remonte en exception et laisse l'exécution RUNNING : la tâche run-workflows la reprend
 * après WORKFLOW_RUN_STALE_MS (src/lib/workflow-run-recovery.ts).
 */
export async function runReservedWorkflow(
  run: { id: string; workflowId: string },
  progress: WorkflowRunProgress
): Promise<{ status: "COMPLETED" | "FAILED"; error?: string; results: StepResult[] }> {
  const results = await executeWorkflowSteps(progress.plan, progress.context, {
    previous: progress.results,
    onProgress: (current) => writeWorkflowRunProgress(run.id, { ...progress, results: current }),
  });
  return finalizeWorkflowRun(run.id, run.workflowId, { ...progress, results });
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
        await runReservedWorkflow({ id: run.id, workflowId: wf.id }, progress);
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
