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
/** Appelé avant chaque écriture de WorkflowRun.update (pour suspendre une exécution). */
let beforeWrite: (data: Record<string, unknown>) => Promise<void> | void = () => undefined;
/** Appelé avant chaque WorkflowRun.updateMany (prise de main de la reprise). */
let beforeClaim: () => void = () => undefined;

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

function setupStore(workflow: Omit<typeof EMAIL_WORKFLOW, "steps"> & { steps: Array<{ id: string; type: string; config: Record<string, unknown> }>; isDemo?: boolean }) {
  prismaMock.workflow.findMany.mockResolvedValue([workflow] as never);
  prismaMock.workflow.update.mockResolvedValue({} as never);
  // Transaction avec annulation (A316) : une panne dans la transaction ne laisse aucune
  // écriture d'exécution partielle, comme PostgreSQL.
  prismaMock.$transaction.mockImplementation((async (arg: unknown) => {
    const snapshot = new Map([...runs].map(([id, run]) => [id, structuredClone(run)]));
    try {
      if (typeof arg === "function") return await (arg as (tx: typeof prismaMock) => unknown)(prismaMock);
      return await Promise.all(arg as Promise<unknown>[]);
    } catch (error) {
      runs.clear();
      for (const [id, run] of snapshot) runs.set(id, run);
      throw error;
    }
  }) as never);
  prismaMock.userSociety.findFirst.mockResolvedValue({ userId: "user-1" } as never);
  prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-1" }] as never);
  prismaMock.notification.create.mockResolvedValue({} as never);
  prismaMock.workflowRun.create.mockImplementation((async ({ data }: { data: Record<string, unknown> }) => {
    const id = String(data.id);
    if (runs.has(id)) throw Object.assign(new Error("Unique"), { code: "P2002" });
    const run: Run = {
      id, workflowId: String(data.workflowId), status: String(data.status),
      startedAt: data.startedAt instanceof Date ? new Date(data.startedAt) : new Date(), completedAt: null, error: null, stepResults: null,
    };
    apply(run, { stepResults: data.stepResults });
    runs.set(id, run);
    return { ...run };
  }) as never);
  prismaMock.workflowRun.update.mockImplementation((async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    await beforeWrite(data);
    const run = runs.get(String(where.id));
    if (!run || !matches(run, where)) throw Object.assign(new Error("Introuvable"), { code: "P2025" });
    if (failWrite(data)) throw new Error("Connexion à la base perdue");
    apply(run, data);
    return { ...run };
  }) as never);
  prismaMock.workflowRun.updateMany.mockImplementation((async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    beforeClaim();
    let count = 0;
    for (const run of runs.values()) {
      if (!matches(run, where)) continue;
      if (failWrite(data)) throw new Error("Connexion à la base perdue");
      apply(run, data);
      count++;
    }
    return { count };
  }) as never);
  prismaMock.workflowRun.findUnique.mockImplementation((async ({ where }: { where: { id: string } }) => {
    const run = runs.get(where.id);
    return run ? structuredClone(run) : null;
  }) as never);
  prismaMock.workflowRun.findMany.mockImplementation((async ({ where }: { where: { status?: string; startedAt?: { lt: Date } } }) => {
    return [...runs.values()]
      .filter((run) => (!where.status || run.status === where.status) && (!where.startedAt || run.startedAt < where.startedAt.lt))
      .map((run) => ({ ...run, workflow: { id: run.workflowId, name: workflow.name, isActive: workflow.isActive, societyId: workflow.societyId, society: { isDemo: workflow.isDemo ?? false } } }));
  }) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  runs.clear();
  failWrite = () => false;
  beforeWrite = () => undefined;
  beforeClaim = () => undefined;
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
    // A316 : clôture non enregistrée = interruption reprise plus tard (pas un échec du créneau).
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ executed: 0, failed: 0, interrupted: 1 });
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
    // Compteur écrit d'abord (ordre des verrous, revue A316) : le premier appel a été annulé
    // avec la transaction, le second est le seul enregistré.
    expect(prismaMock.workflow.update).toHaveBeenCalledTimes(2);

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

describe("Revue de A290 — bail de reprise, libellés, démonstration", () => {
  it("A290 — deux exécutions qui se chevauchent : l'exécution d'origine réveillée après la prise de main n'écrit plus et ne rejoue rien", async () => {
    setupStore(TWO_STEP_WORKFLOW);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let paused!: () => void;
    const pausedSignal = new Promise<void>((resolve) => { paused = resolve; });
    let pauses = 0;
    // L'exécution d'origine se fige juste avant d'écrire « notif en cours ».
    beforeWrite = async (data) => {
      if (pauses === 0 && JSON.stringify(data).includes('"stepId":"notif","status":"running"')) {
        pauses++;
        paused();
        await gate;
      }
    };
    vi.setSystemTime(new Date("2026-12-16T02:00:00.000Z"));
    const original = GET(new Request("http://localhost/api/cron/run-workflows", auth));
    await pausedSignal;

    // 20 minutes plus tard, la reprise prend la main ; pendant qu'elle diffuse, l'origine se réveille.
    let originalDone: Promise<Response> | null = null;
    prismaMock.notification.create.mockImplementation((async () => {
      if (!originalDone) {
        release();
        originalDone = original;
        await original;
      }
      return {};
    }) as never);
    await call("2026-12-16T02:20:00.000Z");
    await originalDone;

    expect(prismaMock.notification.create).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(onlyRun().status).toBe("COMPLETED");
  });

  it("A290 — le message « À vérifier » nomme l'action en français et donne l'heure de Paris", async () => {
    setupStore(EMAIL_WORKFLOW);
    vi.mocked(sendMail).mockImplementation(async () => {
      failWrite = () => true;
      return { success: true } as never;
    });
    await call("2026-12-16T02:00:00.000Z");
    failWrite = () => false;
    await call("2026-12-16T02:20:00.000Z");
    const run = onlyRun();
    expect(run.error).toContain("« Courriel »");
    expect(run.error).toContain("16/12/2026 03:00");
    expect(run.error).not.toContain("send_email");
    expect(run.error).not.toMatch(/T\d\d:\d\d/);
  });

  it("A290 — exécution interrompue de la société de démonstration : clôturée sans rien rejouer, sans alerte", async () => {
    setupStore({ ...EMAIL_WORKFLOW, isDemo: true });
    runs.set("demo", {
      id: "demo", workflowId: "wf-1", status: "RUNNING",
      startedAt: new Date("2026-12-10T02:00:00.000Z"), completedAt: null, error: null, stepResults: null,
    });
    const res = await call("2026-12-16T02:20:00.000Z");
    expect(runs.get("demo")!.status).toBe("FAILED");
    expect(runs.get("demo")!.error).toMatch(/démonstration/);
    expect(sendMail).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
  });
});

describe("A302 — diffusion interrompue : seuls les destinataires non servis sont repris", () => {
  const BROADCAST_WORKFLOW = {
    ...EMAIL_WORKFLOW,
    steps: [
      EMAIL_WORKFLOW.steps[0],
      { id: "diffusion", type: "send_notification", config: { title: "Point du matin" } },
      { id: "mail-final", type: "send_email", config: { to: "direction@bailleur.fr", subject: "Fin", body: "Fin" } },
    ],
  };

  it("A302 — A servi, B en échec, C non servi : la reprise sert B et C une fois, sans doubler A ni les courriels", async () => {
    setupStore(BROADCAST_WORKFLOW);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "A" }, { userId: "B" }, { userId: "C" }] as never);
    const served: string[] = [];
    let failB = true;
    prismaMock.notification.create.mockImplementation((async ({ data }: { data: { userId: string } }) => {
      if (data.userId === "B" && failB) {
        failB = false;
        throw new Error("Connexion à la base perdue");
      }
      served.push(data.userId);
      return {};
    }) as never);

    await call("2026-12-16T02:00:00.000Z");
    expect(served).toEqual(["A"]);
    expect(onlyRun().status).toBe("RUNNING");

    await call("2026-12-16T02:20:00.000Z");
    expect(served).toEqual(["A", "B", "C"]);
    expect(onlyRun().status).toBe("COMPLETED");
    expect(vi.mocked(sendMail).mock.calls.map((c) => c[0])).toEqual(["gestion@bailleur.fr", "direction@bailleur.fr"]);

    await call("2026-12-16T02:40:00.000Z");
    expect(served).toEqual(["A", "B", "C"]);
  });
});

describe("Revue de A302 — prise de main entrelacée avec une livraison", () => {
  it("A302 — une livraison validée par l'exécution d'origine juste avant la prise de main n'est pas écrasée", async () => {
    setupStore({
      ...EMAIL_WORKFLOW,
      steps: [{ id: "diffusion", type: "send_notification", config: { title: "Point" } }],
    });
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "A" }, { userId: "B" }, { userId: "C" }] as never);
    const served: string[] = [];
    let failB = true;
    prismaMock.notification.create.mockImplementation((async ({ data }: { data: { userId: string } }) => {
      if (data.userId === "B" && failB) { failB = false; throw new Error("Connexion à la base perdue"); }
      served.push(data.userId);
      return {};
    }) as never);
    await call("2026-12-16T02:00:00.000Z");
    expect(served).toEqual(["A"]);

    // Entre la lecture de la reprise et sa prise de main, l'exécution d'origine sert B et
    // enregistre sa clé (même transaction, ancien bail encore valide).
    let once = true;
    beforeClaim = () => {
      if (!once) return;
      once = false;
      served.push("B");
      const run = onlyRun();
      const progress = structuredClone(run.stepResults) as { results: Array<{ stepId: string; deliveries?: Record<string, string> }> };
      progress.results = progress.results.map((r) => r.stepId === "diffusion" ? { ...r, deliveries: { A: "done", B: "done" } } : r);
      run.stepResults = progress;
    };
    await call("2026-12-16T02:20:00.000Z");
    expect(served).toEqual(["A", "B", "C"]);
    expect(onlyRun().status).toBe("COMPLETED");
  });
});

describe("A315/A316 — réservation sous verrou et clôture avec ses compteurs", () => {
  it("A315 — le créneau planifié est réservé sous le verrou du workflow, sans contrôle des exécutions en cours", async () => {
    setupStore(EMAIL_WORKFLOW);
    await call("2026-12-16T02:00:00.000Z");
    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
    const [, key] = vi.mocked(prismaMock.$executeRaw).mock.calls[0] as unknown as [TemplateStringsArray, string];
    expect(key).toBe("workflow-run:wf-1");
    expect(prismaMock.workflowRun.findFirst).not.toHaveBeenCalled();
    expect(onlyRun().status).toBe("COMPLETED");
  });

  it("A316 — le compteur du workflow ne s'enregistre pas : rien n'est clôturé à moitié, la reprise clôture sans renvoyer le courriel", async () => {
    setupStore(EMAIL_WORKFLOW);
    prismaMock.workflow.update.mockRejectedValueOnce(new Error("panne compteur"));

    const first = await call("2026-12-16T02:00:00.000Z");
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ failed: 0, interrupted: 1 });
    // Transaction annulée : pas d'exécution COMPLETED avec un compteur à zéro.
    expect(onlyRun().status).toBe("RUNNING");
    expect(workflowRunStepResults(onlyRun().stepResults).map((r) => r.status)).toEqual(["success"]);
    expect(sendMail).toHaveBeenCalledTimes(1);

    const later = await call("2026-12-16T02:20:00.000Z");
    expect(later.status).toBe(200);
    expect(onlyRun().status).toBe("COMPLETED");
    expect(sendMail).toHaveBeenCalledTimes(1);
    // Un appel en échec (annulé) puis un seul compteur enregistré.
    expect(prismaMock.workflow.update).toHaveBeenCalledTimes(2);
  });

  it("A316 — condition fausse puis clôture non enregistrée, workflow désactivé entre-temps : clôturée COMPLETED, pas « étapes restantes non exécutées »", async () => {
    const wf = {
      ...EMAIL_WORKFLOW,
      isActive: true,
      steps: [
        { id: "cond", type: "condition", config: { field: "amount", operator: "gt", value: 900 } },
        EMAIL_WORKFLOW.steps[0],
      ],
    };
    setupStore(wf);
    prismaMock.workflow.update.mockRejectedValueOnce(new Error("panne compteur"));
    await call("2026-12-16T02:00:00.000Z");
    expect(onlyRun().status).toBe("RUNNING");
    wf.isActive = false;
    await call("2026-12-16T02:20:00.000Z");
    expect(onlyRun().status).toBe("COMPLETED");
    expect(onlyRun().error).toBeNull();
    expect(workflowRunStepResults(onlyRun().stepResults).map((r) => r.status)).toEqual(["success", "skipped"]);
    expect(sendMail).not.toHaveBeenCalled();
  });
});
