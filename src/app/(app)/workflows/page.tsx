import { inspectWorkflow } from "@/actions/workflow-review";
import { reviewVersion } from "@/lib/workflow-review-live";
import { getEffectivePermissions } from "@/lib/permissions";
import { WorkflowReview } from "./_components/workflow-review";
import { workflowReviewProposal } from "@/lib/workflow-review-proposal";
import type { Metadata } from "next";
import { workflowRunNeedsReview, workflowRunStepResults } from "@/lib/workflow-run-progress";
import { getFullSession } from "@/lib/auth-session";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import Link from "next/link";
import {
  Workflow, Plus, Play, Clock, Zap, Mail, Bell,
  FileText, ArrowRight, CheckCircle2, XCircle, Timer,
  BookOpen,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/utils";
import { cn } from "@/lib/utils";
import type { WorkflowStep, WorkflowTrigger } from "@/validations/workflow";
import { WorkflowsEmptyState } from "./_components/workflows-empty-state";
import { WorkflowActions } from "./_components/workflow-actions";
import { WorkflowCreateDialog } from "./_components/workflow-create-dialog";
import { requirePageSocietyAccess } from "@/lib/active-society";

const TRIGGER_LABELS: Record<string, { label: string; icon: typeof Zap }> = {
  event: { label: "Événement", icon: Zap },
  schedule: { label: "Planifié", icon: Clock },
  manual: { label: "Manuel", icon: Play },
};

const STEP_ICONS: Record<string, typeof Mail> = {
  send_email: Mail,
  send_notification: Bell,
  generate_pdf: FileText,
  delay: Timer,
  send_reminder: Bell,
  update_status: CheckCircle2,
  create_task: Plus,
  condition: ArrowRight,
  webhook: Zap,
};

export const metadata: Metadata = { title: "Workflows" };

function normalizeTrigger(value: unknown): WorkflowTrigger {
  if (value && typeof value === "object" && "type" in value) {
    const trigger = value as WorkflowTrigger;
    if (trigger.type === "event" || trigger.type === "schedule" || trigger.type === "manual") {
      return trigger;
    }
  }
  return { type: "manual", config: {} };
}

function normalizeSteps(value: unknown): WorkflowStep[] {
  if (!Array.isArray(value)) return [];
  return value.filter((step): step is WorkflowStep => {
    return Boolean(step && typeof step === "object" && "id" in step && "type" in step);
  });
}

export default async function WorkflowsPage() {
  const session = await getFullSession();
  if (!session?.user) redirect("/login");

  const cookieStore = await cookies();
  const societyId = await requirePageSocietyAccess(cookieStore.get("active-society-id")?.value);
  if (!societyId) redirect("/");

  const workflows = await prisma.workflow.findMany({
    where: { societyId },
    include: {
      runs: {
        orderBy: { createdAt: "desc" },
        take: 3,
        select: { id: true, status: true, createdAt: true, completedAt: true, error: true, stepResults: true },
      },
    },
    orderBy: [{ isActive: "desc" }, { updatedAt: "desc" }],
  });

  // Revue A302 : workflows ayant une exécution RUNNING (en cours ou interrompue, reprise
  // automatiquement) — leur bouton Exécuter est désactivé.
  const runningWorkflowIds = new Set(
    (await prisma.workflowRun.findMany({
      where: { status: "RUNNING", workflow: { societyId } },
      select: { workflowId: true },
      distinct: ["workflowId"],
    })).map((run) => run.workflowId)
  );

  const access = workflows.some(wf => wf.runs[0]?.status === "FAILED")
    ? await getEffectivePermissions(session.user.id, societyId) : null;
  const canReview = access?.permissions.parametres?.includes("read");
  const activeCount = workflows.filter((w) => w.isActive).length;
  const totalRuns = workflows.reduce((s, w) => s + w.runCount, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Workflow className="h-6 w-6 text-[var(--color-brand-blue)]" />
            Workflows
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            {workflows.length} workflow{workflows.length > 1 ? "s" : ""}
            {activeCount > 0 && ` · ${activeCount} actif${activeCount > 1 ? "s" : ""}`}
            {totalRuns > 0 && ` · ${totalRuns} exécution${totalRuns > 1 ? "s" : ""}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="gap-1.5">
            <Link href="/aide/automatisation">
              <BookOpen className="h-4 w-4" />
              Guide workflows
            </Link>
          </Button>
          {workflows.length > 0 && <WorkflowCreateDialog societyId={societyId} />}
        </div>
      </div>

      {workflows.length === 0 ? (
        <WorkflowsEmptyState createAction={<WorkflowCreateDialog societyId={societyId} />} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {workflows.map((wf) => {
            const latest = wf.runs[0];
            const proposal = latest && !runningWorkflowIds.has(wf.id)
              && latest.createdAt.getTime() > (wf.runs[1]?.createdAt.getTime() ?? -Infinity)
              ? workflowReviewProposal(societyId, latest)
              : null;
            const revision = proposal && canReview
              ? reviewVersion(session.user.id, societyId, wf.id, wf.updatedAt, latest) : null;
            const trigger = normalizeTrigger(wf.trigger);
            const steps = normalizeSteps(wf.steps);
            const triggerConfig = TRIGGER_LABELS[trigger.type] ?? TRIGGER_LABELS.manual;
            const TriggerIcon = triggerConfig.icon;

            return (
              <Card key={wf.id} className={cn("hover:shadow-brand-lg transition-shadow", wf.isActive && "border-[var(--color-brand-cyan)]/30")}>
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-base flex items-center gap-2">
                      {wf.isActive ? (
                        <div className="h-2 w-2 rounded-full bg-success animate-pulse" />
                      ) : (
                        <div className="h-2 w-2 rounded-full bg-muted" />
                      )}
                      {wf.name}
                    </CardTitle>
                    <Badge variant={wf.isActive ? "success" : "outline"} className="text-xs">
                      {wf.isActive ? "Actif" : "Inactif"}
                    </Badge>
                  </div>
                  {wf.description && (
                    <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{wf.description}</p>
                  )}
                </CardHeader>
                <CardContent className="space-y-3">
                  {/* Trigger */}
                  <div className="flex items-center gap-2 text-xs">
                    <div className="flex h-6 w-6 items-center justify-center rounded bg-highlight-soft text-highlight">
                      <TriggerIcon className="h-3 w-3" />
                    </div>
                    <span className="text-muted-foreground">Déclencheur :</span>
                    <span className="font-medium">{triggerConfig.label}</span>
                    {trigger.type === "schedule" && <code>{String(trigger.config?.cron ?? "")} UTC</code>}
                    {trigger.type === "event" && <code>{String(trigger.config?.event ?? "")}</code>}
                  </div>

                  {/* Steps flow */}
                  <div className="flex items-center gap-1 overflow-x-auto py-1">
                    {steps.slice(0, 5).map((step, i) => {
                      const StepIcon = STEP_ICONS[step.type] ?? Zap;
                      return (
                        <div key={step.id} className="flex items-center gap-1 shrink-0">
                          {i > 0 && <ArrowRight className="h-3 w-3 text-muted-foreground/40" />}
                          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-muted text-muted-foreground hover:bg-accent transition-colors" title={step.type}>
                            <StepIcon className="h-3.5 w-3.5" />
                          </div>
                        </div>
                      );
                    })}
                    {steps.length > 5 && (
                      <span className="text-xs text-muted-foreground ml-1">+{steps.length - 5}</span>
                    )}
                  </div>

                  {/* Stats */}
                  <div className="flex items-center justify-between text-xs text-muted-foreground pt-2 border-t">
                    <span className="tabular-nums">{wf.runCount} exécution{wf.runCount > 1 ? "s" : ""}</span>
                    {wf.lastRunAt && (
                      <span>Dernière : {formatDate(wf.lastRunAt)}</span>
                    )}
                  </div>

                  {/* Recent runs */}
                  {wf.runs.length > 0 && (
                    <div className="space-y-1">
                      {wf.runs.map((run) => (
                        <div key={run.id} className="flex items-center gap-2 text-xs">
                          {run.status === "COMPLETED" ? (
                            <CheckCircle2 className="h-3 w-3 text-success" />
                          ) : run.status === "FAILED" ? (
                            <XCircle className="h-3 w-3 text-danger" />
                          ) : (
                            <Timer className="h-3 w-3 text-warning animate-spin" />
                          )}
                          <span className="text-muted-foreground">{formatDate(run.createdAt)}</span>
                          <Badge variant={run.status === "COMPLETED" ? "success" : run.status === "FAILED" ? "destructive" : "outline"} className="text-xs">
                            {run.status === "COMPLETED" ? "OK" : run.status === "FAILED" ? (workflowRunNeedsReview(run) ? "À vérifier" : "Erreur") : "En cours"}
                          </Badge>
                          {run.error && <span className="text-danger break-all">{run.error}</span>}
                          {workflowRunStepResults(run.stepResults).some((step) => step.status === "skipped") && <span>Étapes ignorées</span>}
                        </div>
                      ))}
                    </div>
                  )}

                  {proposal && (
                    <WorkflowReview key={revision ?? JSON.stringify([societyId, latest.id, proposal])} proposal={proposal}
                      inspectAction={revision ? inspectWorkflow.bind(null, wf.id, revision) : undefined} />
                  )}

                  <WorkflowActions
                    societyId={societyId}
                    workflowId={wf.id}
                    workflowName={wf.name}
                    isActive={wf.isActive}
                    runInProgress={runningWorkflowIds.has(wf.id)}
                  />
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
