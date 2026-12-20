import { prisma } from "@/lib/prisma";
import { reportError } from "@/lib/non-blocking-log";
import {
  closeRunWithCounters,
  finalizeWorkflowRun,
  runReservedWorkflow,
  WorkflowFinalizationError,
  WorkflowLeaseLostError,
  writeWorkflowRunProgress,
} from "@/lib/workflow-engine";
import {
  DELIVERY_STEP_TYPES,
  formatParisDateTime,
  readWorkflowRunProgress,
  REPLAYABLE_STEP_TYPES,
  stepLabel,
  stopReasonFrom,
  TO_VERIFY_PREFIX,
  type StepResult,
  type WorkflowRunProgress,
} from "@/lib/workflow-run-progress";

/**
 * Reprise des exécutions de workflow interrompues (audit A290, 16/12/2026).
 *
 * Une exécution est réservée (WorkflowRun RUNNING) avant tout effet. Si le processus
 * s'arrête ou si une écriture échoue, elle resterait RUNNING indéfiniment. La tâche
 * run-workflows appelle `recoverStaleWorkflowRuns` à chaque passage :
 * - réservation RUNNING depuis plus de WORKFLOW_RUN_STALE_MS (bien au-delà de la durée
 *   maximale d'une fonction Vercel) ;
 * - prise de main conditionnelle (`startedAt` inchangé → nouveau `startedAt`) : deux
 *   passages simultanés ne reprennent jamais la même exécution, et `startedAt` sert de
 *   bail : l'exécution d'origine, si elle se réveille, ne peut plus rien écrire ni faire ;
 * - une étape commencée sans issue enregistrée (`running`) n'est JAMAIS rejouée si elle a
 *   un effet externe non transactionnel (courriel, webhook) : elle devient « à vérifier »
 *   et l'exécution est clôturée en échec visible (historique /workflows, Sentry) ;
 * - une diffusion de notifications interrompue reprend ses seuls destinataires non servis
 *   (clé « étape + destinataire » écrite dans la transaction de la notification, A302) ;
 * - société de démonstration : clôture sans rien rejouer ni alerter ;
 * - sinon seules les étapes non terminées sont exécutées, puis l'exécution est clôturée ;
 * - exécution sans progression (format antérieur), workflow désactivé ou trop de reprises :
 *   clôture en échec, sans rien rejouer.
 */

/** Délai après lequel une réservation RUNNING est considérée comme interrompue. */
export const WORKFLOW_RUN_STALE_MS = 15 * 60_000;
/** Passages au-delà desquels on ne reprend plus (1 exécution initiale + 2 reprises). */
export const WORKFLOW_RUN_MAX_ATTEMPTS = 3;
/** Exécutions examinées par passage de la tâche (les suivantes au passage d'après). */
export const WORKFLOW_RUN_RECOVERY_BATCH = 20;

export type WorkflowRunRecoverySummary = {
  examined: number;
  /** Exécutions reprises et terminées sans échec. */
  completed: number;
  /** Exécutions clôturées en échec (étape en échec, désactivation, trop de reprises). */
  failed: number;
  /** Exécutions clôturées « à vérifier » (effet d'une étape incertain). */
  toVerify: number;
  /** Exécutions de la société de démonstration clôturées sans rien rejouer (pas un échec). */
  demoClosed: number;
  /**
   * Étapes terminées mais clôture non enregistrée (A316) : l'exécution reste RUNNING et sera
   * clôturée à un passage suivant, sans rien rejouer. Pas un échec ; alerte Sentry à partir
   * de WORKFLOW_RUN_MAX_ATTEMPTS passages.
   */
  interrupted: number;
  /** Erreurs de la reprise elle-même (l'exécution reste RUNNING pour le passage suivant). */
  errors: string[];
};

function closeRemaining(progress: WorkflowRunProgress, results: StepResult[], reason: string): StepResult[] {
  const seen = new Set(results.map((r) => r.stepId));
  return [
    ...results,
    ...progress.plan.filter((step) => !seen.has(step.id)).map((step) => ({ stepId: step.id, status: "skipped" as const, output: reason })),
  ];
}

export async function recoverStaleWorkflowRuns(now: Date = new Date()): Promise<WorkflowRunRecoverySummary> {
  const summary: WorkflowRunRecoverySummary = { examined: 0, completed: 0, failed: 0, toVerify: 0, demoClosed: 0, interrupted: 0, errors: [] };
  const stale = await prisma.workflowRun.findMany({
    where: {
      status: "RUNNING",
      startedAt: { lt: new Date(now.getTime() - WORKFLOW_RUN_STALE_MS) },
    },
    orderBy: { startedAt: "asc" },
    take: WORKFLOW_RUN_RECOVERY_BATCH,
    select: {
      id: true,
      workflowId: true,
      startedAt: true,
      stepResults: true,
      workflow: { select: { name: true, isActive: true, societyId: true, society: { select: { isDemo: true, isActive: true } } } },
    },
  });

  for (const run of stale) {
    summary.examined++;
    let attempts = 0;
    try {
      const interruptedAt = formatParisDateTime(run.startedAt);
      // Prise de main : seule l'invocation qui change startedAt poursuit. Elle ne touche PAS à
      // stepResults : une livraison validée par l'exécution d'origine juste avant (ancien bail
      // encore valide) serait sinon écrasée par la valeur lue plus haut (revue A302).
      const claim = await prisma.workflowRun.updateMany({
        where: { id: run.id, status: "RUNNING", startedAt: run.startedAt },
        data: { startedAt: now },
      });
      if (claim.count !== 1) {
        summary.examined--;
        continue;
      }
      // Relecture après la prise de main : plus aucune autre écriture n'est possible (bail).
      const fresh = await prisma.workflowRun.findUnique({ where: { id: run.id }, select: { stepResults: true } });
      const readProgress = readWorkflowRunProgress(fresh?.stepResults ?? null);
      // Le passage est compté dès la prise de main (une reprise qui s'interrompt compte aussi).
      const progress = readProgress ? { ...readProgress, attempts: readProgress.attempts + 1 } : null;
      if (progress) await writeWorkflowRunProgress(run.id, now, progress);
      attempts = progress?.attempts ?? 0;

      // Société de démonstration (aucun envoi réel) : clôture sans rien rejouer ni alerter.
      if (run.workflow.society?.isDemo) {
        await prisma.workflowRun.update({
          where: { id: run.id, status: "RUNNING", startedAt: now },
          data: {
            status: "FAILED",
            completedAt: now,
            error: `Exécution interrompue le ${interruptedAt} dans la société de démonstration : clôturée sans rien rejouer.`,
          },
        });
        summary.demoClosed++;
        continue;
      }

      if (!progress) {
        const error = `${TO_VERIFY_PREFIX} : exécution interrompue (commencée le ${interruptedAt}) sans progression enregistrée ; ses effets éventuels ne sont pas rejoués.`;
        // A316 : clôture et compteurs ensemble, workflow verrouillé d'abord (ordre de deleteWorkflow).
        await prisma.$transaction(
          (tx) => closeRunWithCounters(tx, run.id, run.workflowId, now, { status: "FAILED", completedAt: now, error }, run.startedAt),
          { maxWait: 10_000, timeout: 15_000 }
        );
        summary.toVerify++;
        reportError("workflow-run-recovery.to-verify", new Error(error), { runId: run.id, workflowId: run.workflowId });
        continue;
      }

      // Étape commencée sans issue enregistrée : une condition est réévaluée, une diffusion
      // reprend ses seuls destinataires non servis (A302) ; un courriel ou un webhook n'est
      // jamais rejoué (« à vérifier »).
      const stepType = new Map(progress.plan.map((step) => [step.id, step.type]));
      const results: StepResult[] = [];
      for (const result of progress.results) {
        if (result.status !== "running") {
          results.push(result);
          continue;
        }
        const type = stepType.get(result.stepId);
        if (REPLAYABLE_STEP_TYPES.has(type ?? "")) continue;
        if (DELIVERY_STEP_TYPES.has(type ?? "")) {
          results.push(result);
          continue;
        }
        results.push({
          ...result,
          status: "uncertain",
          error: `${TO_VERIFY_PREFIX} : l’action « ${stepLabel(type)} » a commencé le ${formatParisDateTime(result.startedAt ?? run.startedAt)} sans que son résultat soit enregistré ; elle n’est pas rejouée (contrôler si le courriel ou l’appel est parti).`,
        });
      }

      const base: WorkflowRunProgress = { ...progress, results };
      const hasUncertain = results.some((r) => r.status === "uncertain");
      // Après un arrêt (échec, condition fausse), les étapes suivantes seront seulement notées
      // « ignorées », sans effet : il ne reste rien à exécuter. Cas d'une clôture non
      // enregistrée (A316) : étapes terminées, la reprise clôture sans rien refaire, même
      // workflow désactivé ou nombre de passages atteint.
      const remaining =
        !stopReasonFrom(results) &&
        progress.plan.some((step) => !results.some((r) => r.stepId === step.id && r.status !== "running"));

      let closing: { results: StepResult[]; error?: string } | null = null;
      if (hasUncertain) {
        closing = { results: closeRemaining(progress, results, "Non exécutée : l’effet de l’étape précédente est à vérifier") };
      } else if (remaining && progress.attempts > WORKFLOW_RUN_MAX_ATTEMPTS) {
        closing = {
          results: closeRemaining(progress, results, "Non exécutée : exécution interrompue à plusieurs reprises"),
          error: `Exécution interrompue ${progress.attempts - 1} fois : étapes restantes non exécutées.`,
        };
      } else if (remaining && (!run.workflow.isActive || run.workflow.society?.isActive === false)) {
        closing = {
          results: closeRemaining(progress, results, "Non exécutée : workflow désactivé avant la reprise"),
          error: "Exécution interrompue puis workflow désactivé : étapes restantes non exécutées.",
        };
      }

      if (closing) {
        const closed: WorkflowRunProgress = { ...base, results: closing.results };
        if (closing.error && !hasUncertain) {
          // Échec sans étape en échec : le motif est porté par la diffusion interrompue
          // (destinataires servis conservés) ou par la première étape non exécutée.
          const target =
            closed.results.find((r) => r.status === "running") ??
            closed.results.find((r) => r.status === "skipped" && !progress.results.some((p) => p.stepId === r.stepId));
          if (target) Object.assign(target, { status: "failed", error: closing.error });
        }
        for (const r of closed.results) {
          if (r.status === "running") Object.assign(r, { status: "skipped", output: "Non poursuivie : exécution clôturée" });
        }
        const outcome = await finalizeWorkflowRun(run.id, run.workflowId, closed, now, now);
        if (hasUncertain) {
          summary.toVerify++;
          reportError("workflow-run-recovery.to-verify", new Error(outcome.error ?? TO_VERIFY_PREFIX), {
            runId: run.id, workflowId: run.workflowId, societyId: run.workflow.societyId,
          });
        } else {
          summary.failed++;
        }
        continue;
      }

      // Reprise des seules étapes non terminées.
      const resumed: WorkflowRunProgress = base; // attempts déjà incrémenté et enregistré
      const outcome = await runReservedWorkflow({ id: run.id, workflowId: run.workflowId, lease: now }, resumed);
      if (outcome.status === "COMPLETED") summary.completed++;
      else summary.failed++;
    } catch (error) {
      // A316 (revue) : clôture non enregistrée — interruption, pas une erreur de la reprise.
      if (error instanceof WorkflowFinalizationError) {
        summary.interrupted++;
        if (attempts >= WORKFLOW_RUN_MAX_ATTEMPTS) {
          reportError("workflow-run-recovery.finalization-stuck", error, {
            runId: run.id, workflowId: run.workflowId, societyId: run.workflow.societyId, attempts,
          });
        }
        continue;
      }
      // Workflow supprimé pendant la reprise : historique effacé, rien à clôturer.
      if (error instanceof WorkflowLeaseLostError) {
        summary.examined--;
        continue;
      }
      if (summary.errors.length < 10) {
        summary.errors.push(`Reprise ${run.workflow.name} (${run.id}) : ${error instanceof Error ? error.message : "Erreur"}`);
      }
    }
  }
  return summary;
}
