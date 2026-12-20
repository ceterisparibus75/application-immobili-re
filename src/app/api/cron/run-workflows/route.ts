import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { matchesSchedule } from "@/lib/workflow-schedule";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { reserveWorkflowRun, runReservedWorkflow, WorkflowInterruption, WorkflowLeaseLostError } from "@/lib/workflow-engine";
import { reportError } from "@/lib/non-blocking-log";
import { newWorkflowRunProgress, type WorkflowStep } from "@/lib/workflow-run-progress";
import { recoverStaleWorkflowRuns, type WorkflowRunRecoverySummary } from "@/lib/workflow-run-recovery";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");

  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const now = new Date();
  let executed = 0;
  let failed = 0;
  let interrupted = 0;
  const errors: string[] = [];

  try {
    // Récupérer tous les workflows actifs de type "schedule"
    const workflows = await prisma.workflow.findMany({
      where: { isActive: true, trigger: { path: ["type"], equals: "schedule" }, society: { ...NOT_DEMO_SOCIETY, isActive: true } },
    });

    const scheduled = workflows.filter((wf) => {
      const trigger = wf.trigger as { type: string; config?: { cron?: string } };
      return trigger?.type === "schedule";
    });

    for (const wf of scheduled) {
      try {
        const trigger = wf.trigger as { type: string; config?: { cron?: string } };
        const cron = trigger.config?.cron;

        const due = matchesSchedule(cron, now);
        if (due === null) throw new Error("Expression cron invalide");
        if (!due) continue;

        // La clé primaire réserve le créneau avant tout effet externe, même
        // lorsque deux invocations arrivent pendant la même minute. La progression
        // (contexte, étapes figées) est écrite avec la réservation, puis avant et
        // après chaque étape : une exécution interrompue est reprise ou clôturée par
        // recoverStaleWorkflowRuns (A290), jamais laissée RUNNING.
        const slot = Math.floor(now.getTime() / 60_000);
        const steps = (wf.steps as WorkflowStep[]) ?? [];
        const progress = newWorkflowRunProgress(
          { societyId: wf.societyId, triggeredBy: "system", event: "schedule" },
          steps,
          now
        );
        // A315 : même verrou de réservation que l'exécution manuelle (créneau jamais
        // bloqué par une exécution en cours ; doublon de créneau = déjà réservé).
        const reservation = await reserveWorkflowRun(wf.id, progress, { id: "schedule-" + wf.id + "-" + slot, scheduledVersion: wf.updatedAt });
        if (reservation.status !== "reserved") continue; // créneau déjà réservé ou workflow supprimé
        const run = reservation.run;

        const outcome = await runReservedWorkflow(
          { id: run.id, workflowId: wf.id, lease: new Date(progress.firstStartedAt) },
          progress
        );
        const hasFailed = outcome.status === "FAILED";

        if (hasFailed) {
          failed++;
          if (errors.length < 10) errors.push(`Workflow ${wf.name}: ${outcome.error}`);
        } else {
          executed++;
        }
      } catch (err) {
        // Reprise par un autre passage : l'exécution continue ailleurs, pas un échec ici.
        if (err instanceof WorkflowLeaseLostError) continue;
        // Interruption (progression ou diffusion non enregistrée) : l'exécution reste RUNNING
        // et sera reprise sans doublon après 15 min — comptée à part, pas en échec.
        if (err instanceof WorkflowInterruption) {
          interrupted++;
          reportError("cron/run-workflows.interrupted", err, { workflowId: wf.id });
          if (errors.length < 10) errors.push(`Workflow ${wf.name}: ${err.message} — reprise automatique dans 15 minutes`);
          continue;
        }
        failed++;
        if (errors.length < 10) {
          errors.push(`Workflow ${wf.name}: ${err instanceof Error ? err.message : "Erreur"}`);
        }
      }
    }

    // A290 : reprise ou clôture des exécutions interrompues (réservations RUNNING anciennes).
    let recovery: WorkflowRunRecoverySummary | undefined;
    try {
      recovery = await recoverStaleWorkflowRuns(now);
    } catch (err) {
      recovery = { examined: 0, completed: 0, failed: 0, toVerify: 0, demoClosed: 0, interrupted: 0, errors: [err instanceof Error ? err.message : "Erreur"] };
    }
    for (const message of recovery.errors) if (errors.length < 10) errors.push(message);
    // Une clôture en échec ou « à vérifier » compte comme un échec (signalé une seule fois :
    // l'exécution n'est plus RUNNING au passage suivant).
    const recoveryFailed = recovery.failed + recovery.toVerify + recovery.errors.length;

    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
    return cronJsonResponse(
      {
        ok: failed === 0 && recoveryFailed === 0,
        scheduled: scheduled.length,
        executed,
        failed,
        ...(interrupted + recovery.interrupted > 0 ? { interrupted: interrupted + recovery.interrupted } : {}),
        errors: errors.length > 0 ? errors : undefined,
        ...(recovery.examined > 0 || recovery.errors.length > 0
          ? { recovery: { examined: recovery.examined, completed: recovery.completed, failed: recovery.failed, toVerify: recovery.toVerify, demoClosed: recovery.demoClosed, interrupted: recovery.interrupted } }
          : {}),
      },
      { succeeded: executed + recovery.completed, failed: failed + recoveryFailed }
    );
  } catch (err) {
    console.error("[cron/run-workflows]", err);
    return NextResponse.json({ error: "Erreur interne" }, { status: 500 });
  }
}
