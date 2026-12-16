import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

// Moteur réel (étapes, réservation, reprise) : seuls l'envoi de courriel, le quota et
// le signalement Sentry sont simulés. Les exécutions sont gardées dans une table en mémoire
// pour reproduire la panne puis les passages suivants de la tâche (audit A290).
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/email", () => ({ sendMail: vi.fn() }));
vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: vi.fn(async () => null) }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn(), logNonBlocking: vi.fn() }));

import { sendMail } from "@/lib/email";
import { reportError } from "@/lib/non-blocking-log";
import { workflowRunStepResults } from "@/lib/workflow-run-progress";
import { GET } from "./route";

type Run = {
  id: string;
  workflowId: string;
  status: string;
  startedAt: Date;
  completedAt: Date | null;
  error: string | null;
  stepResults: unknown;
};

const runs = new Map<string, Run>();
/** Renvoie true pour faire échouer une écriture de WorkflowRun (panne simulée). */
let failWrite: (data: Record<string, unknown>) => boolean = () => false;

function matches(run: Run, where: Record<string, unknown>): boolean {
  if (where.id !== undefined && run.id !== where.id) return false;
  if (where.status !== undefined && run.status !== where.status) return false;
  if (where.startedAt instanceof Date && run.startedAt.getTime() !== where.startedAt.getTime()) return false;
  return true;
}

function apply(run: Run, data: Record<string, unknown>) {
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) (run as Record<string, unknown>)[key] = structuredClone(value);
  }
}

const EMAIL_WORKFLOW = {
  id: "wf-1",
  name: "Courriel du matin",
  societyId: "soc-1",
  isActive: true,
  trigger: { type: "schedule", config: { cron: "0 2 * * *" } },
  steps: [{ id: "mail", type: "send_email", config: { to: "gestion@bailleur.fr", subject: "Point", body: "Bonjour" } }],
};

const TWO_STEP_WORKFLOW = {
  ...EMAIL_WORKFLOW,
  steps: [
    EMAIL_WORKFLOW.steps[0],
    { id: "notif", type: "send_notification", config: { title: "Courriel envoyé", targetUserId: "user-1" } },
  ],
};

const auth = { headers: { Authorization: "Bearer cron-secret" } };
const call = (iso: string) => {
  vi.setSystemTime(new Date(iso));
  return GET(new Request("http://localhost/api/cron/run-workflows", auth));
};

function setupStore(workflow: Omit<typeof EMAIL_WORKFLOW, "steps"> & { steps: Array<{ id: string; type: string; config: Record<string, unknown> }> }) {
  prismaMock.workflow.findMany.mockResolvedValue([workflow] as never);
  prismaMock.workflow.update.mockResolvedValue({} as never);
  prismaMock.userSociety.findFirst.mockResolvedValue({ userId: "user-1" } as never);
  prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
  prismaMock.notification.create.mockResolvedValue({} as never);
  prismaMock.workflowRun.create.mockImplementation((async ({ data }: { data: Record<string, unknown> }) => {
    const id = String(data.id);
    if (runs.has(id)) throw Object.assign(new Error("Unique"), { code: "P2002" });
    const run: Run = {
      id, workflowId: String(data.workflowId), status: String(data.status),
      startedAt: new Date(), completedAt: null, error: null, stepResults: null,
    };
    apply(run, { stepResults: data.stepResults });
    runs.set(id, run);
    return { ...run };
  }) as never);
  prismaMock.workflowRun.update.mockImplementation((async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    const run = runs.get(String(where.id));
    if (!run || !matches(run, where)) throw Object.assign(new Error("Introuvable"), { code: "P2025" });
    if (failWrite(data)) throw new Error("Connexion à la base perdue");
    apply(run, data);
    return { ...run };
  }) as never);
  prismaMock.workflowRun.updateMany.mockImplementation((async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    let count = 0;
    for (const run of runs.values()) {
      if (!matches(run, where)) continue;
      if (failWrite(data)) throw new Error("Connexion à la base perdue");
      apply(run, data);
      count++;
    }
    return { count };
  }) as never);
  prismaMock.workflowRun.findMany.mockImplementation((async ({ where }: { where: { status?: string; startedAt?: { lt: Date } } }) => {
    return [...runs.values()]
      .filter((run) => (!where.status || run.status === where.status) && (!where.startedAt || run.startedAt < where.startedAt.lt))
      .map((run) => ({ ...run, workflow: { id: run.workflowId, name: workflow.name, isActive: workflow.isActive, societyId: workflow.societyId } }));
  }) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  runs.clear();
  failWrite = () => false;
  process.env.CRON_SECRET = "cron-secret";
  vi.mocked(sendMail).mockResolvedValue({ success: true } as never);
});

const onlyRun = () => [...runs.values()][0];

describe("A290 — reprise d'une exécution planifiée interrompue", () => {
  it("A290 — l'écriture du résultat échoue après l'envoi : l'exécution est clôturée à la reprise, sans second courriel", async () => {
    setupStore(EMAIL_WORKFLOW);
    // Seule l'écriture finale (statut terminal) échoue, comme dans la reproduction de l'audit.
    failWrite = (data) => data.status === "COMPLETED" || data.status === "FAILED";

    const first = await call("2026-12-16T02:00:00.000Z");
    expect(first.status).toBe(500);
    expect(onlyRun().status).toBe("RUNNING");

    failWrite = () => false;
    // Même créneau puis minute suivante : la réservation n'est pas rejouée.
    await call("2026-12-16T02:00:30.000Z");
    await call("2026-12-16T02:01:00.000Z");
    expect(sendMail).toHaveBeenCalledTimes(1);

    // Après le délai de reprise, la réservation ancienne est détectée et clôturée.
    const later = await call("2026-12-16T02:20:00.000Z");
    expect(later.status).toBe(200);
    const run = onlyRun();
    expect(run.status).toBe("COMPLETED");
    expect(run.completedAt).not.toBeNull();
    expect(workflowRunStepResults(run.stepResults).map((r) => r.status)).toEqual(["success"]);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(prismaMock.workflow.update).toHaveBeenCalledTimes(1);

    // Passages suivants : plus rien à reprendre, aucun doublon.
    await call("2026-12-16T02:40:00.000Z");
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(onlyRun().status).toBe("COMPLETED");
  });

  it("A290 — courriel peut-être parti mais non enregistré : clôture en échec « à vérifier », jamais renvoyé", async () => {
    setupStore(EMAIL_WORKFLOW);
    // Toutes les écritures échouent après l'envoi : l'étape reste « en cours » en base.
    vi.mocked(sendMail).mockImplementation(async () => {
      failWrite = () => true;
      return { success: true } as never;
    });

    await call("2026-12-16T02:00:00.000Z");
    expect(onlyRun().status).toBe("RUNNING");

    failWrite = () => false;
    vi.mocked(sendMail).mockResolvedValue({ success: true } as never);
    const later = await call("2026-12-16T02:20:00.000Z");
    const run = onlyRun();
    expect(run.status).toBe("FAILED");
    expect(run.error).toMatch(/^À vérifier/);
    expect(workflowRunStepResults(run.stepResults).map((r) => r.status)).toEqual(["uncertain"]);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalled();
    expect((await later.json()).recovery).toMatchObject({ toVerify: 1 });
  });

  it("A290 — interruption entre deux étapes : seule l'étape non terminée est reprise", async () => {
    setupStore(TWO_STEP_WORKFLOW);
    // La réservation de la 2e étape échoue : le courriel est enregistré comme réussi.
    failWrite = (data) => JSON.stringify(data).includes('"stepId":"notif"');

    await call("2026-12-16T02:00:00.000Z");
    expect(onlyRun().status).toBe("RUNNING");
    expect(prismaMock.notification.create).not.toHaveBeenCalled();

    failWrite = () => false;
    await call("2026-12-16T02:20:00.000Z");
    const run = onlyRun();
    expect(run.status).toBe("COMPLETED");
    expect(workflowRunStepResults(run.stepResults).map((r) => [r.stepId, r.status])).toEqual([
      ["mail", "success"],
      ["notif", "success"],
    ]);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(prismaMock.notification.create).toHaveBeenCalledTimes(1);
  });

  it("A290 — une exécution récente (moins de 15 minutes) n'est pas reprise", async () => {
    setupStore(EMAIL_WORKFLOW);
    failWrite = (data) => data.status === "COMPLETED";
    await call("2026-12-16T02:00:00.000Z");
    failWrite = () => false;
    await call("2026-12-16T02:10:00.000Z");
    expect(onlyRun().status).toBe("RUNNING");
  });

  it("A290 — deux reprises simultanées : une seule prend la main", async () => {
    setupStore(TWO_STEP_WORKFLOW);
    failWrite = (data) => JSON.stringify(data).includes('"stepId":"notif"');
    await call("2026-12-16T02:00:00.000Z");
    failWrite = () => false;
    vi.setSystemTime(new Date("2026-12-16T02:20:00.000Z"));
    await Promise.all([
      GET(new Request("http://localhost/api/cron/run-workflows", auth)),
      GET(new Request("http://localhost/api/cron/run-workflows", auth)),
    ]);
    expect(onlyRun().status).toBe("COMPLETED");
    expect(prismaMock.notification.create).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("A290 — une exécution ancienne sans progression enregistrée est clôturée en échec à vérifier", async () => {
    setupStore(EMAIL_WORKFLOW);
    runs.set("ancienne", {
      id: "ancienne", workflowId: "wf-1", status: "RUNNING",
      startedAt: new Date("2026-12-10T02:00:00.000Z"), completedAt: null, error: null, stepResults: null,
    });
    await call("2026-12-16T02:20:00.000Z");
    const run = runs.get("ancienne")!;
    expect(run.status).toBe("FAILED");
    expect(run.error).toMatch(/^À vérifier/);
    expect(sendMail).not.toHaveBeenCalled();
  });
});
