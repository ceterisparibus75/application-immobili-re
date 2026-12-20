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

function isUniqueViolation(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "P2002";
}

function isForeignKeyViolation(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "P2003";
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
 * Clôture non enregistrée (audit A316, 16/12/2026) : les étapes sont terminées et leur
 * progression enregistrée, mais la transaction « clôture + compteurs » a échoué. Rien
 * n'est perdu ni à refaire : l'exécution reste RUNNING et la reprise (run-workflows) la
 * clôture sans rejouer aucune étape. Interruption (jamais un échec) : `results` porte le
 * résultat réel des étapes, que l'appelant peut annoncer.
 */
export class WorkflowFinalizationError extends WorkflowInterruption {
  constructor(
    runId: string,
    readonly outcome: { status: "COMPLETED" | "FAILED"; error?: string; results: StepResult[] },
    cause?: unknown
  ) {
    super(`Clôture de l’exécution ${runId} non enregistrée (étapes terminées)`, cause);
    this.name = "WorkflowFinalizationError";
  }
}

/**
 * Clôture une exécution (COMPLETED ou FAILED) et met à jour les compteurs du workflow
 * dans UNE transaction (A316) : l'exécution n'est jamais COMPLETED avec des compteurs non
 * mis à jour. Écriture conditionnelle sur le statut RUNNING et le bail : une exécution
 * reprise ou déjà clôturée n'est pas réécrite (WorkflowLeaseLostError) et les compteurs
 * ne sont jamais incrémentés deux fois. Toute autre panne → WorkflowFinalizationError :
 * rien n'est écrit, l'exécution reste RUNNING avec ses étapes terminées.
 */
export async function finalizeWorkflowRun(
  runId: string,
  workflowId: string,
  progress: WorkflowRunProgress,
  lease: Date,
  now: Date = new Date()
): Promise<{ status: "COMPLETED" | "FAILED"; error?: string; results: StepResult[] }> {
  const outcome = { ...workflowRunOutcome(progress.results), results: progress.results };
  try {
    await prisma.$transaction((tx) => closeRunWithCounters(tx, runId, workflowId, lease, {
      status: outcome.status,
      completedAt: now,
      stepResults: progress as never,
      ...(outcome.error ? { error: outcome.error } : {}),
    }, workflowRunStartedAt(progress, now)), { maxWait: 10_000, timeout: 15_000 });
  } catch (error) {
    if (error instanceof WorkflowLeaseLostError) throw error;
    throw new WorkflowFinalizationError(runId, outcome, error);
  }
  return outcome;
}

/** Heure réelle de l'exécution (premier démarrage) pour `lastRunAt`, sinon `fallback`. */
function workflowRunStartedAt(progress: Pick<WorkflowRunProgress, "firstStartedAt">, fallback: Date): Date {
  const started = new Date(progress.firstStartedAt);
  return Number.isNaN(started.getTime()) ? fallback : started;
}

type CloseDb = Pick<Prisma.TransactionClient, "workflow" | "workflowRun">;

/**
 * Clôture d'une exécution et compteurs du workflow, dans la transaction de l'appelant.
 * Ordre des verrous (revue de A316) : le WORKFLOW d'abord (compteur), l'exécution
 * ensuite — même ordre que `deleteWorkflow` (workflow, puis exécutions en cascade) ;
 * l'ordre inverse provoquait un interblocage (40P01) avec une suppression simultanée.
 * Workflow supprimé (P2025 sur le compteur) ou exécution reprise/clôturée (P2025 sur
 * l'exécution) → WorkflowLeaseLostError, transaction annulée.
 * `lastRunAt` = heure réelle de l'exécution, jamais reculée par une clôture tardive.
 */
export async function closeRunWithCounters(
  tx: CloseDb,
  runId: string,
  workflowId: string,
  lease: Date,
  data: { status: "COMPLETED" | "FAILED"; completedAt: Date; error?: string; stepResults?: never },
  ranAt: Date
): Promise<void> {
  try {
    await tx.workflow.update({ where: { id: workflowId }, data: { runCount: { increment: 1 } } });
  } catch (error) {
    if (isRecordNotFound(error)) throw new WorkflowLeaseLostError(runId);
    throw error;
  }
  await tx.workflow.updateMany({
    where: { id: workflowId, OR: [{ lastRunAt: null }, { lastRunAt: { lt: ranAt } }] },
    data: { lastRunAt: ranAt },
  });
  try {
    await tx.workflowRun.update({ where: { id: runId, status: "RUNNING", startedAt: lease }, data });
  } catch (error) {
    if (isRecordNotFound(error)) throw new WorkflowLeaseLostError(runId);
    throw error;
  }
}

// ─── Réservation sérialisée par workflow (audit A315, 16/12/2026) ────────────

/** Clé du verrou transactionnel de réservation d'un workflow (pg_advisory_xact_lock). */
export function workflowRunLockKey(workflowId: string): string {
  return `workflow-run:${workflowId}`;
}

export type WorkflowRunReservation =
  | { status: "reserved"; run: { id: string } }
  /** Exécution manuelle refusée : une exécution du workflow est déjà RUNNING. */
  | { status: "pending" }
  /** Identifiant déjà réservé (créneau planifié ou clé d'événement) : rien à faire. */
  | { status: "duplicate" }
  /** Workflow supprimé pendant la réservation (clé étrangère) : rien n'a été créé. */
  | { status: "missing" };

/**
 * Réserve une exécution (WorkflowRun RUNNING avec sa progression) sous le verrou
 * transactionnel du workflow. Les trois points d'entrée (manuel, planifié, événement)
 * prennent ce même verrou : la lecture « aucune exécution RUNNING » et la création d'une
 * exécution manuelle sont atomiques au regard de toute autre réservation du même workflow
 * — deux lancements manuels simultanés n'en créent qu'un. Le verrou ne couvre que la
 * lecture et l'insertion : il est libéré (fin de transaction) AVANT toute étape, donc
 * jamais tenu pendant un effet externe, et la reprise des exécutions (prise de main
 * conditionnelle sur startedAt) ne le prend pas.
 * `refuseIfRunning` (exécution manuelle seulement) : une exécution planifiée ou
 * événementielle n'est jamais bloquée par une exécution en cours (déclencheur propre,
 * clé de créneau ou d'événement).
 */
export async function reserveWorkflowRun(
  workflowId: string,
  progress: WorkflowRunProgress,
  options: { id?: string; refuseIfRunning?: boolean; scheduledVersion?: Date } = {}
): Promise<WorkflowRunReservation> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workflowRunLockKey(workflowId)}::text))`;
      if (options.scheduledVersion) {
        await tx.$queryRaw`SELECT "id" FROM "Workflow" WHERE "id" = ${workflowId} FOR UPDATE`;
        const current = await tx.workflow.findFirst({
          where: {
            id: workflowId, updatedAt: options.scheduledVersion,
            isActive: true, society: { isDemo: false, isActive: true },
          },
          select: { id: true },
        });
        if (!current) return { status: "missing" } as const;
      }
      if (options.refuseIfRunning) {
        const pending = await tx.workflowRun.findFirst({
          where: { workflowId, status: "RUNNING" },
          select: { id: true },
        });
        if (pending) return { status: "pending" } as const;
      }
      const run = await tx.workflowRun.create({
        data: reservedRunData(workflowId, progress, options.id),
        select: { id: true },
      });
      return { status: "reserved", run } as const;
    }, { maxWait: 10_000, timeout: 10_000, isolationLevel: "ReadCommitted" });
  } catch (error) {
    if (options.id && isUniqueViolation(error)) return { status: "duplicate" };
    if (isForeignKeyViolation(error)) return { status: "missing" };
    throw error;
  }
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
      let run: { id: string };
      try {
        // A315 : réservation sous le verrou du workflow (jamais bloquée par une exécution en cours).
        const reservation = await reserveWorkflowRun(wf.id, progress, { id: runId });
        if (reservation.status === "missing") continue; // workflow supprimé entre-temps
        if (reservation.status !== "reserved") {
          result.alreadyStarted++;
          continue;
        }
        run = reservation.run;
      } catch (error) {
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
