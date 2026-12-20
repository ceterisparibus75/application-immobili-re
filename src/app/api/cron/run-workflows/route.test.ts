import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { executeWorkflowSteps } = vi.hoisted(() => ({
  executeWorkflowSteps: vi.fn(),
}));

vi.mock("@/lib/workflow-steps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workflow-steps")>()),
  executeWorkflowSteps,
}));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET } from "./route";

const SCHEDULED_WORKFLOW = {
  id: "wf-1",
  updatedAt: new Date(0),
  name: "Envoi mensuel",
  societyId: "soc-1",
  isActive: true,
  trigger: { type: "schedule", config: { cron: "0 2 * * *" } },
  steps: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-04-26T02:00:00.000Z"));
  process.env.CRON_SECRET = "cron-secret";
  prismaMock.workflow.findFirst.mockResolvedValue({ id: "wf-1" } as never);
  prismaMock.workflow.findMany.mockResolvedValue([]);
  prismaMock.workflowRun.create.mockResolvedValue({ id: "run-1" } as never);
  prismaMock.workflowRun.update.mockResolvedValue({} as never);
  prismaMock.workflow.update.mockResolvedValue({} as never);
  executeWorkflowSteps.mockResolvedValue([{ status: "success" }]);
  prismaMock.workflowRun.findMany.mockResolvedValue([]);
});

describe("GET /api/cron/run-workflows", () => {
  it("retourne 401 si CRON_SECRET non configuré ou header manquant", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(new Request("http://localhost/api/cron/run-workflows") as never);
    expect(response.status).toBe(401);
    process.env.CRON_SECRET = "cron-secret";
  });

  it("retourne 401 si Authorization incorrect", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/run-workflows", {
        headers: { Authorization: "Bearer wrong" },
      }) as never
    );
    expect(response.status).toBe(401);
  });

  it("retourne scheduled=0 s'il n'y a aucun workflow actif planifié", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/run-workflows", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ok: true, scheduled: 0, executed: 0, failed: 0 });
    expect(executeWorkflowSteps).not.toHaveBeenCalled();
  });

  it("ignore les workflows sans trigger schedule", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([
      { ...SCHEDULED_WORKFLOW, trigger: { type: "manual" } },
    ] as never);

    const response = await GET(
      new Request("http://localhost/api/cron/run-workflows", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.scheduled).toBe(0);
    expect(executeWorkflowSteps).not.toHaveBeenCalled();
  });

  it("ignore un workflow planifié sans expression cron", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([
      { ...SCHEDULED_WORKFLOW, trigger: { type: "schedule", config: {} } },
    ] as never);

    const response = await GET(
      new Request("http://localhost/api/cron/run-workflows", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.scheduled).toBe(1);
    expect(body.executed).toBe(0);
  });

  it("ignore les autres créneaux", async () => {
    vi.setSystemTime(new Date("2026-04-26T02:01:00Z"));
    prismaMock.workflow.findMany.mockResolvedValue([SCHEDULED_WORKFLOW] as never);
    await GET(new Request("http://localhost", { headers: { Authorization: "Bearer cron-secret" } }));
    expect(prismaMock.workflowRun.create).not.toHaveBeenCalled();
  });

  it("ne rejoue pas un créneau réservé par un autre processus", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([SCHEDULED_WORKFLOW] as never);
    prismaMock.workflowRun.create.mockRejectedValueOnce({ code: "P2002" });
    const res = await GET(new Request("http://localhost", { headers: { Authorization: "Bearer cron-secret" } }));
    expect(await res.json()).toMatchObject({ executed: 0, failed: 0 });
    expect(executeWorkflowSteps).not.toHaveBeenCalled();
  });

  it("exécute un workflow planifié avec succès", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([SCHEDULED_WORKFLOW] as never);
    executeWorkflowSteps.mockResolvedValue([{ status: "success" }]);

    const response = await GET(
      new Request("http://localhost/api/cron/run-workflows", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, scheduled: 1, executed: 1, failed: 0 });
    expect(prismaMock.workflowRun.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "COMPLETED" }) })
    );
  });

  it("comptabilise un workflow dont une étape échoue", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([SCHEDULED_WORKFLOW] as never);
    executeWorkflowSteps.mockResolvedValue([{ status: "failed", error: "step error" }]);

    const response = await GET(
      new Request("http://localhost/api/cron/run-workflows", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body).toMatchObject({ ok: false, outcome: "failure", scheduled: 1, executed: 0, failed: 1 });
    expect(prismaMock.workflowRun.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) })
    );
  });

  it("comptabilise un workflow qui lève une exception", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([SCHEDULED_WORKFLOW] as never);
    prismaMock.workflowRun.create.mockRejectedValue(new Error("DB error"));

    const response = await GET(
      new Request("http://localhost/api/cron/run-workflows", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.failed).toBe(1);
    expect(body.errors).toEqual(expect.arrayContaining([expect.stringContaining("Envoi mensuel")]));
  });

  it("retourne 500 si prisma.workflow.findMany échoue", async () => {
    prismaMock.workflow.findMany.mockRejectedValue(new Error("DB error"));
    const response = await GET(
      new Request("http://localhost/api/cron/run-workflows", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(response.status).toBe(500);
  });
});

describe("A147 — planification effective", () => {
  it("A147 — un workflow « lundi 8 h » ne s'exécute qu'une fois sur une semaine de passages (et non à chaque passage)", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([
      { ...SCHEDULED_WORKFLOW, trigger: { type: "schedule", config: { cron: "0 8 * * 1" } } },
    ] as never);
    let executions = 0;
    // Sept jours (lundi 14 au dimanche 20/12/2026), passages à 2 h, 8 h et 8 h 01 UTC.
    for (let day = 14; day <= 20; day++) {
      for (const time of ["02:00", "08:00", "08:01"]) {
        vi.setSystemTime(new Date(`2026-12-${day}T${time}:00.000Z`));
        const res = await GET(new Request("http://localhost", { headers: { Authorization: "Bearer cron-secret" } }));
        executions += (await res.json()).executed;
      }
    }
    expect(executions).toBe(1);
    expect(executeWorkflowSteps).toHaveBeenCalledTimes(1);
    expect(prismaMock.workflowRun.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ id: "schedule-wf-1-" + Math.floor(Date.parse("2026-12-14T08:00:00Z") / 60_000) }),
    }));
  });

  it("A147 — une expression de planification invalide est signalée en échec, jamais exécutée", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([
      { ...SCHEDULED_WORKFLOW, trigger: { type: "schedule", config: { cron: "0 25 * * *" } } },
    ] as never);
    const res = await GET(new Request("http://localhost", { headers: { Authorization: "Bearer cron-secret" } }));
    expect(await res.json()).toMatchObject({ executed: 0, failed: 1 });
    expect(executeWorkflowSteps).not.toHaveBeenCalled();
  });
});

describe("Revue de A302 — interruption d'une exécution planifiée", () => {
  it("A302 — une interruption (reprise plus tard) est comptée « interrompue », pas en échec", async () => {
    const { WorkflowInterruption } = await import("@/lib/workflow-steps");
    prismaMock.workflow.findMany.mockResolvedValue([SCHEDULED_WORKFLOW] as never);
    executeWorkflowSteps.mockRejectedValueOnce(new WorkflowInterruption("Diffusion interrompue : connexion perdue"));
    const res = await GET(new Request("http://localhost", { headers: { Authorization: "Bearer cron-secret" } }));
    const body = await res.json();
    expect(body).toMatchObject({ failed: 0, interrupted: 1 });
  });
});

it("T05 désactivation du deuxième workflow avant sa réservation", async () => {
  let active = true;
  prismaMock.workflow.findMany.mockResolvedValue([
    SCHEDULED_WORKFLOW,
    { ...SCHEDULED_WORKFLOW, id: "wf-2" },
  ] as never);
  prismaMock.workflow.findFirst
    .mockResolvedValueOnce(SCHEDULED_WORKFLOW as never)
    .mockResolvedValueOnce(null);
  executeWorkflowSteps.mockImplementationOnce(async () => {
    active = false;
    return [];
  });
  const response = await GET(
    new Request("http://localhost/api/cron/run-workflows", {
      headers: { Authorization: "Bearer cron-secret" },
    }) as never,
  );
  expect(active).toBe(false);
  expect(executeWorkflowSteps).toHaveBeenCalledTimes(1);
  expect(prismaMock.workflowRun.create).toHaveBeenCalledTimes(1);
  expect(response.status).toBe(200);
});
