import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { matchesSchedule } from "@/lib/workflow-schedule";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { executeWorkflowSteps } from "@/lib/workflow-engine";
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
  const errors: string[] = [];

  try {
    // Récupérer tous les workflows actifs de type "schedule"
    const workflows = await prisma.workflow.findMany({
      where: { isActive: true, trigger: { path: ["type"], equals: "schedule" }, society: NOT_DEMO_SOCIETY },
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
        // lorsque deux invocations arrivent pendant la même minute.
        const slot = Math.floor(now.getTime() / 60_000);
        const run = await prisma.workflowRun.create({
          data: {
            id: "schedule-" + wf.id + "-" + slot,
            workflowId: wf.id,
            triggeredBy: "system",
            status: "RUNNING",
          },
        }).catch((error: unknown) => {
          if (error && typeof error === "object" && "code" in error && error.code === "P2002") return null;
          throw error;
        });
        if (!run) continue;

        const steps = (wf.steps as Array<{ id: string; type: string; config: Record<string, unknown> }>) ?? [];
        const stepResults = await executeWorkflowSteps(steps, {
          societyId: wf.societyId,
          triggeredBy: "system",
          event: "schedule",
        });

        const hasFailed = stepResults.some((r) => r.status === "failed");

        await Promise.all([
          prisma.workflowRun.update({
            where: { id: run.id },
            data: {
              status: hasFailed ? "FAILED" : "COMPLETED",
              completedAt: new Date(),
              stepResults: stepResults as never,
              ...(hasFailed
                ? { error: stepResults.find((r) => r.status === "failed")?.error }
                : {}),
            },
          }),
          prisma.workflow.update({
            where: { id: wf.id },
            data: { lastRunAt: now, runCount: { increment: 1 } },
          }),
        ]);

        if (hasFailed) {
          failed++;
          const errStep = stepResults.find((r) => r.status === "failed");
          if (errors.length < 10) errors.push(`Workflow ${wf.name}: ${errStep?.error}`);
        } else {
          executed++;
        }
      } catch (err) {
        failed++;
        if (errors.length < 10) {
          errors.push(`Workflow ${wf.name}: ${err instanceof Error ? err.message : "Erreur"}`);
        }
      }
    }

    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
    return cronJsonResponse(
      {
        ok: failed === 0,
        scheduled: scheduled.length,
        executed,
        failed,
        errors: errors.length > 0 ? errors : undefined,
      },
      { succeeded: executed, failed }
    );
  } catch (err) {
    console.error("[cron/run-workflows]", err);
    return NextResponse.json({ error: "Erreur interne" }, { status: 500 });
  }
}
