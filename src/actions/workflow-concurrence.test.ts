import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

// Audit A315/A316 (16/12/2026) : scénarios de l'audit inversés. Moteur réel (réservation,
// étapes, clôture, reprise) sur une base en mémoire qui reproduit les deux propriétés de
// PostgreSQL en jeu : le verrou transactionnel pg_advisory_xact_lock (tenu jusqu'à la fin
// de la transaction) et l'annulation d'une transaction en échec.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn(async () => undefined) }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn(), logNonBlocking: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/action-society", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/action-society")>()),
  requireSocietyActionContext: vi.fn(async () => ({ userId: "user-1", societyId: "soc-1", role: "ADMIN_SOCIETE" })),
}));

import { createAuditLog } from "@/lib/audit";
import { triggerEventWorkflows } from "@/lib/workflow-engine";
import { recoverStaleWorkflowRuns } from "@/lib/workflow-run-recovery";
import { reportError } from "@/lib/non-blocking-log";
import {
  RUN_PENDING_MESSAGE,
  RUN_WORKFLOW_DELETED_DURING_MESSAGE,
  RUN_WORKFLOW_DELETED_MESSAGE,
  workflowRunStepResults,
} from "@/lib/workflow-run-progress";
import { WORKFLOW_RUN_MAX_ATTEMPTS } from "@/lib/workflow-run-recovery";
import { GET as runScheduled } from "@/app/api/cron/run-workflows/route";
import { runWorkflow } from "./workflow";

type Run = { id: string; workflowId: string; status: string; startedAt: Date; completedAt: Date | null; error: string | null; stepResults: unknown };
type Wf = { id: string; name: string; societyId: string; isActive: boolean; trigger: unknown; steps: unknown; runCount: number; lastRunAt: Date | null };

let runs: Map<string, Run>;
let workflow: Wf;
let notifications: string[];
let events: string[];
let locks: Map<string, Promise<void>>;
/** Workflow supprimé (suppression en cascade de ses exécutions). */
let deleted: boolean;
/** Ordre des écritures de clôture (workflow / exécution). */
let writes: string[];
let seq = 0;
/** Appelé après la lecture « aucune exécution RUNNING » (fenêtre de course de l'audit). */
let afterPendingRead: () => Promise<void>;
/** Appelé avant chaque notification (pour suspendre une exécution en cours). */
let beforeNotification: () => Promise<void>;

const tick = (ms = 15) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function matches(run: Run, where: Record<string, unknown>): boolean {
  if (where.id !== undefined && run.id !== where.id) return false;
  if (where.workflowId !== undefined && run.workflowId !== where.workflowId) return false;
  if (typeof where.status === "string" && run.status !== where.status) return false;
  if (where.startedAt instanceof Date && run.startedAt.getTime() !== where.startedAt.getTime()) return false;
  const lt = (where.startedAt as { lt?: Date } | undefined)?.lt;
  if (lt && !(run.startedAt < lt)) return false;
  return true;
}

function apply(run: Run, data: Record<string, unknown>) {
  for (const [key, value] of Object.entries(data)) if (value !== undefined) (run as Record<string, unknown>)[key] = structuredClone(value);
}

function setup(trigger: unknown = { type: "manual", config: {} }) {
  runs = new Map();
  notifications = [];
  events = [];
  locks = new Map();
  deleted = false;
  writes = [];
  afterPendingRead = async () => undefined;
  beforeNotification = async () => undefined;
  workflow = {
    id: "wf-1", name: "Alerte gestion", societyId: "soc-1", isActive: true, trigger,
    steps: [{ id: "n", type: "send_notification", config: { title: "Point", targetUserId: "user-1" } }],
    runCount: 0, lastRunAt: null,
  };
  process.env.CRON_SECRET = "cron-secret";

  prismaMock.workflow.findMany.mockImplementation((async () => [structuredClone(workflow)]) as never);
  prismaMock.workflow.findFirst.mockImplementation((async () => (deleted ? null : structuredClone(workflow))) as never);
  prismaMock.workflow.update.mockImplementation((async ({ data }: { data: { runCount?: { increment: number }; lastRunAt?: Date } }) => {
    if (deleted) throw Object.assign(new Error("Introuvable"), { code: "P2025" });
    writes.push("workflow");
    if (data.runCount) workflow.runCount += data.runCount.increment;
    if (data.lastRunAt) workflow.lastRunAt = data.lastRunAt;
    return { ...workflow };
  }) as never);
  prismaMock.workflow.updateMany.mockImplementation((async ({ where, data }: { where: { OR: Array<{ lastRunAt: null | { lt: Date } }> }; data: { lastRunAt: Date } }) => {
    const lt = where.OR.find((c) => c.lastRunAt !== null)?.lastRunAt as { lt: Date };
    if (deleted || (workflow.lastRunAt && !(workflow.lastRunAt < lt.lt))) return { count: 0 };
    workflow.lastRunAt = data.lastRunAt;
    return { count: 1 };
  }) as never);
  prismaMock.userSociety.findFirst.mockResolvedValue({ userId: "user-1" } as never);
  prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
  prismaMock.notification.create.mockImplementation((async () => {
    await beforeNotification();
    notifications.push("user-1");
    return {};
  }) as never);
  prismaMock.workflowRun.findFirst.mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
    const found = [...runs.values()].find((run) => matches(run, where));
    await afterPendingRead();
    return found ? { id: found.id } : null;
  }) as never);
  prismaMock.workflowRun.create.mockImplementation((async ({ data }: { data: Record<string, unknown> }) => {
    if (deleted) throw Object.assign(new Error("Clé étrangère"), { code: "P2003" });
    const id = String(data.id ?? `run-${++seq}`);
    if (runs.has(id)) throw Object.assign(new Error("Unique"), { code: "P2002" });
    const run: Run = { id, workflowId: String(data.workflowId), status: String(data.status), startedAt: new Date(data.startedAt as Date), completedAt: null, error: null, stepResults: null };
    apply(run, { stepResults: data.stepResults });
    runs.set(id, run);
    events.push(`création ${String(data.triggeredBy)}`);
    return { id };
  }) as never);
  prismaMock.workflowRun.update.mockImplementation((async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    const run = runs.get(String(where.id));
    if (!run || !matches(run, where)) throw Object.assign(new Error("Introuvable"), { code: "P2025" });
    if (data.status) writes.push("exécution");
    apply(run, data);
    return { ...run };
  }) as never);
  prismaMock.workflowRun.updateMany.mockImplementation((async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    let count = 0;
    for (const run of runs.values()) if (matches(run, where)) { apply(run, data); count++; }
    return { count };
  }) as never);
  prismaMock.workflowRun.findUnique.mockImplementation((async ({ where }: { where: { id: string } }) => {
    const run = runs.get(where.id);
    return run ? structuredClone(run) : null;
  }) as never);
  prismaMock.workflowRun.findMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
    [...runs.values()].filter((run) => matches(run, where)).map((run) => ({
      ...structuredClone(run),
      workflow: { name: workflow.name, isActive: workflow.isActive, societyId: workflow.societyId, society: { isDemo: false } },
    }))) as never);

  // Transaction : verrou consultatif tenu jusqu'à la fin, annulation en cas d'échec.
  prismaMock.$transaction.mockImplementation((async (arg: unknown) => {
    const held: Array<() => void> = [];
    const snapshot = { runs: new Map([...runs].map(([id, run]) => [id, structuredClone(run)])), wf: { ...workflow }, notifications: [...notifications] };
    const tx = {
      workflow: prismaMock.workflow,
      workflowRun: prismaMock.workflowRun,
      notification: prismaMock.notification,
      $executeRaw: async (_sql: TemplateStringsArray, key: string) => {
        const previous = locks.get(key) ?? Promise.resolve();
        let release!: () => void;
        const mine = new Promise<void>((resolve) => { release = resolve; });
        locks.set(key, previous.then(() => mine));
        held.push(release);
        await previous;
        return 1;
      },
    };
    try {
      if (typeof arg === "function") return await (arg as (t: typeof tx) => unknown)(tx);
      return await Promise.all(arg as Promise<unknown>[]);
    } catch (error) {
      runs = snapshot.runs;
      workflow = snapshot.wf;
      notifications = snapshot.notifications;
      throw error;
    } finally {
      for (const release of held) release();
    }
  }) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  setup();
});

describe("A315 — lancements simultanés d'un même workflow", () => {
  it("A315 — deux exécutions manuelles simultanées : une seule exécution, une seule notification, compteur à 1", async () => {
    // Fenêtre de l'audit : chaque appel s'arrête juste après sa lecture « aucune exécution ».
    afterPendingRead = () => tick();
    const results = await Promise.all([runWorkflow("soc-1", "wf-1"), runWorkflow("soc-1", "wf-1")]);

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => !r.success)).toEqual({ success: false, error: RUN_PENDING_MESSAGE });
    expect(runs.size).toBe(1);
    expect([...runs.values()][0].status).toBe("COMPLETED");
    expect(notifications).toHaveLength(1);
    expect(workflow.runCount).toBe(1);
  });

  it("A315 — exécution manuelle pendant une exécution planifiée en cours : refusée, aucun doublon", async () => {
    setup({ type: "schedule", config: { cron: "* * * * *" } });
    let releaseNotification!: () => void;
    const held = new Promise<void>((resolve) => { releaseNotification = resolve; });
    beforeNotification = () => held;

    const scheduled = runScheduled(new Request("http://localhost/api/cron/run-workflows", { headers: { Authorization: "Bearer cron-secret" } }));
    await tick();
    const manual = await runWorkflow("soc-1", "wf-1");
    releaseNotification();
    const response = await scheduled;

    expect(manual).toEqual({ success: false, error: RUN_PENDING_MESSAGE });
    expect(response.status).toBe(200);
    expect(runs.size).toBe(1);
    expect(notifications).toHaveLength(1);
    expect(workflow.runCount).toBe(1);
  });

  it("A315 — événement arrivé pendant la réservation manuelle : il attend le verrou puis s'exécute (jamais bloqué par l'exécution manuelle)", async () => {
    setup({ type: "event", config: { event: "invoice.overdue" } });
    let first = true;
    afterPendingRead = async () => {
      if (!first) return;
      first = false;
      await tick(30);
    };
    const manual = runWorkflow("soc-1", "wf-1");
    await tick(5);
    const event = triggerEventWorkflows("invoice.overdue", { societyId: "soc-1", entityId: "inv-1" }, { idempotencyKey: "t1" });
    const [manualResult, eventResult] = await Promise.all([manual, event]);

    // L'événement n'a réservé qu'après la fin de la réservation manuelle (verrou partagé).
    expect(events).toEqual(["création user-1", "création system"]);
    expect(manualResult.success).toBe(true);
    expect(eventResult).toMatchObject({ ok: true, started: 1 });
    expect(runs.size).toBe(2);
  });
});

describe("A316 — action terminée, écriture du compteur en échec", () => {
  it("A316 — le succès réel est annoncé, la relance est refusée et la reprise clôture sans refaire l'action", async () => {
    prismaMock.workflow.update.mockRejectedValueOnce(new Error("panne compteur"));

    const first = await runWorkflow("soc-1", "wf-1");
    expect(first.success).toBe(true);
    expect(first.data).toMatchObject({ actionsPerformed: true });
    expect(first.data?.message).toMatch(/^Workflow exécuté\. L’enregistrement de la fin de l’exécution sera terminé automatiquement dans 15 minutes, sans refaire les actions\. Ne la relancez pas\.$/);
    expect(first.error).toBeUndefined();
    expect(notifications).toHaveLength(1);
    // Clôture et compteur annulés ensemble : jamais COMPLETED avec un compteur à zéro.
    const run = [...runs.values()][0];
    expect(run.status).toBe("RUNNING");
    expect(workflowRunStepResults(run.stepResults).map((r) => r.status)).toEqual(["success"]);
    expect(workflow.runCount).toBe(0);

    // Relance immédiate : refusée, pas de seconde notification.
    expect(await runWorkflow("soc-1", "wf-1")).toEqual({ success: false, error: RUN_PENDING_MESSAGE });
    expect(notifications).toHaveLength(1);

    // Reprise après le délai : clôture et compteur enregistrés, rien n'est refait.
    const summary = await recoverStaleWorkflowRuns(new Date(Date.now() + 16 * 60_000));
    expect(summary).toMatchObject({ examined: 1, completed: 1, failed: 0, toVerify: 0, errors: [] });
    expect([...runs.values()][0].status).toBe("COMPLETED");
    expect(workflow.runCount).toBe(1);
    expect(notifications).toHaveLength(1);
  });

  it("A316 — journal d'audit en échec après l'action : succès annoncé quand même", async () => {
    vi.mocked(createAuditLog).mockRejectedValueOnce(new Error("panne journal"));
    const result = await runWorkflow("soc-1", "wf-1");
    expect(result).toMatchObject({ success: true, data: { actionsPerformed: true, message: "Workflow exécuté" } });
    expect([...runs.values()][0].status).toBe("COMPLETED");
    expect(workflow.runCount).toBe(1);
  });

  it("A316 — étape en échec et clôture non enregistrée : l'échec réel est annoncé avec la mention de clôture différée", async () => {
    workflow.steps = [{ id: "n", type: "send_notification", config: { title: "Point", targetUserId: "inconnu" } }];
    prismaMock.userSociety.findFirst.mockResolvedValue(null as never);
    prismaMock.workflow.update.mockRejectedValueOnce(new Error("panne compteur"));
    const result = await runWorkflow("soc-1", "wf-1");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Ne la relancez pas\.$/);
    expect(result.error).not.toBe("Erreur lors de l'exécution");
    expect(notifications).toHaveLength(0);
  });
});

describe("Revue de A315/A316 — verrous, suppression, reprise en panne", () => {
  it("clôture : le workflow est verrouillé (compteur) avant l'exécution, comme deleteWorkflow — pas d'interblocage", async () => {
    await runWorkflow("soc-1", "wf-1");
    expect(writes).toEqual(["workflow", "exécution"]);
  });

  it("réservation en lecture validée (ReadCommitted), verrou du workflow", async () => {
    await runWorkflow("soc-1", "wf-1");
    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: "ReadCommitted" }));
  });

  it("lastRunAt = heure réelle de l'exécution, jamais reculée par une clôture tardive", async () => {
    prismaMock.workflow.update.mockRejectedValueOnce(new Error("panne compteur"));
    const before = Date.now();
    await runWorkflow("soc-1", "wf-1");
    const startedAt = [...runs.values()][0].startedAt;
    await recoverStaleWorkflowRuns(new Date(Date.now() + 16 * 60_000));
    expect(workflow.lastRunAt?.getTime()).toBe(startedAt.getTime());
    expect(startedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("workflow supprimé pendant l'exécution : message propre, jamais « sera reprise »", async () => {
    beforeNotification = async () => {
      deleted = true;
      runs.clear();
    };
    const result = await runWorkflow("soc-1", "wf-1");
    expect(result).toEqual({ success: false, error: RUN_WORKFLOW_DELETED_DURING_MESSAGE });
    expect(notifications).toHaveLength(0);
  });

  it("workflow supprimé entre la lecture et la réservation (clé étrangère) : message clair", async () => {
    afterPendingRead = async () => { deleted = true; };
    const result = await runWorkflow("soc-1", "wf-1");
    expect(result).toEqual({ success: false, error: RUN_WORKFLOW_DELETED_MESSAGE });
    expect(runs.size).toBe(0);
  });

  it("reprise dont la clôture échoue : comptée « interrompue » (pas une erreur), alerte Sentry au-delà du nombre de passages", async () => {
    prismaMock.workflow.update.mockRejectedValue(new Error("panne compteur"));
    await runWorkflow("soc-1", "wf-1");
    let now = Date.now();
    for (let pass = 1; pass <= WORKFLOW_RUN_MAX_ATTEMPTS; pass++) {
      now += 16 * 60_000;
      const summary = await recoverStaleWorkflowRuns(new Date(now));
      expect(summary).toMatchObject({ examined: 1, interrupted: 1, completed: 0, failed: 0, errors: [] });
    }
    const stuck = vi.mocked(reportError).mock.calls.filter(([key]) => key === "workflow-run-recovery.finalization-stuck");
    expect(stuck.length).toBeGreaterThanOrEqual(1);
    expect([...runs.values()][0].status).toBe("RUNNING");
    expect(notifications).toHaveLength(1);

    prismaMock.workflow.update.mockReset();
    setupCounter();
    const summary = await recoverStaleWorkflowRuns(new Date(now + 16 * 60_000));
    expect(summary).toMatchObject({ completed: 1, interrupted: 0 });
    expect(workflow.runCount).toBe(1);
    expect(notifications).toHaveLength(1);
  });
});

function setupCounter() {
  prismaMock.workflow.update.mockImplementation((async ({ data }: { data: { runCount?: { increment: number } } }) => {
    if (data.runCount) workflow.runCount += data.runCount.increment;
    return { ...workflow };
  }) as never);
}
