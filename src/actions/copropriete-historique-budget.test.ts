// Historique des décisions sur un budget de copropriété (décision de
// l'utilisateur du 17/12/2026) : soumission, approbation, rejet, réapprobation
// par une assemblée ultérieure, trace conservée.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { UserRole } from "@/generated/prisma/client";
import { approveBudget, markAssemblyHeld, rejectBudget, submitBudget } from "@/actions/copropriete";
import { assemblyNotHeldMessage } from "@/lib/copro-assembly-held";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));

const S = "society-1";
type Decision = { budgetId: string; decision: string; decidedAt: Date; assemblyId: string | null; decidedById: string | null };

let budget: { id: string; coproprieteId: string; status: string; approvedAt: Date | null; approvedByAssemblyId: string | null };
let decisions: Decision[];
const assemblies: Record<string, { id: string; coproprieteId: string; date: Date; status?: string }> = {
  AGF: { id: "AGF", coproprieteId: "copro", date: new Date("2099-06-20T10:00:00Z"), status: "PLANNED" },
  AGX: { id: "AGX", coproprieteId: "copro", date: new Date("2026-02-01T10:00:00Z"), status: "CANCELLED" },
  AG1: { id: "AG1", coproprieteId: "copro", date: new Date("2026-03-01T10:00:00Z") },
  AG2: { id: "AG2", coproprieteId: "copro", date: new Date("2026-06-01T10:00:00Z") },
  AG0: { id: "AG0", coproprieteId: "copro", date: new Date("2026-01-15T10:00:00Z") },
};

beforeEach(() => {
  mockAuthSession(UserRole.ADMIN_SOCIETE);
  budget = { id: "budget", coproprieteId: "copro", status: "DRAFT", approvedAt: null, approvedByAssemblyId: null };
  decisions = [];
  db.coproBudget.findFirst.mockImplementation((async () => ({ ...budget })) as never);
  db.coproAssembly.findFirst.mockImplementation((async ({ where }: { where: { id: string } }) => assemblies[where.id] ?? null) as never);
  // Écriture conditionnée au statut, comme PostgreSQL : un seul gagnant.
  db.coproBudget.updateMany.mockImplementation((async ({ where, data }: { where: { status: string }; data: object }) => {
    if (budget.status !== where.status) return { count: 0 };
    Object.assign(budget, data);
    return { count: 1 };
  }) as never);
  db.coproBudgetDecision.create.mockImplementation((async ({ data }: { data: Decision }) => {
    decisions.push(data);
    return data;
  }) as never);
  db.coproBudgetDecision.findFirst.mockImplementation((async ({ where }: { where: { decision: string } }) => {
    const last = decisions.filter((d) => d.decision === where.decision).sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime())[0];
    if (!last) return null;
    return { decidedAt: last.decidedAt, assembly: last.assemblyId ? { id: last.assemblyId, date: assemblies[last.assemblyId]!.date } : null };
  }) as never);
});

describe("historique des décisions d'un budget", () => {
  it("soumission par un gestionnaire : décision datée, avec son auteur", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    expect((await submitBudget(S, "budget")).success).toBe(true);
    expect(budget.status).toBe("SUBMITTED");
    expect(decisions).toMatchObject([{ decision: "SUBMITTED", decidedById: "user-1", assemblyId: null }]);
    expect((await submitBudget(S, "budget")).error).toBe("Ce budget est déjà soumis");
  });

  it("rejet par AG1 puis réapprobation par AG2, ultérieure : la trace du rejet reste", async () => {
    expect((await rejectBudget(S, "budget", "AG1")).success).toBe(true);
    expect(budget.status).toBe("REJECTED");
    expect((await approveBudget(S, "budget", "AG2")).success).toBe(true);
    expect(budget).toMatchObject({ status: "APPROVED", approvedByAssemblyId: "AG2" });
    expect(decisions.map((d) => [d.decision, d.assemblyId])).toEqual([["REJECTED", "AG1"], ["APPROVED", "AG2"]]);
  });

  it("budget rejeté : réapprobation refusée sans assemblée, par la même assemblée ou par une assemblée antérieure", async () => {
    await rejectBudget(S, "budget", "AG1");
    expect((await approveBudget(S, "budget")).error).toMatch(/assemblée générale ultérieure/);
    expect((await approveBudget(S, "budget", "AG1")).error).toMatch(/tenue après le rejet/);
    expect((await approveBudget(S, "budget", "AG0")).error).toMatch(/tenue après le rejet/);
    expect(budget.status).toBe("REJECTED");
    expect(decisions).toHaveLength(1);
  });

  it("assemblée à venir : approbation initiale, rejet et réapprobation refusés avec un message clair", async () => {
    expect((await approveBudget(S, "budget", "AGF")).error).toMatch(/n'est pas encore tenue/);
    expect((await rejectBudget(S, "budget", "AGF")).error).toMatch(/n'est pas encore tenue/);
    await rejectBudget(S, "budget", "AG1");
    expect((await approveBudget(S, "budget", "AGF")).error).toMatch(/n'est pas encore tenue/);
    expect(budget.status).toBe("REJECTED");
    expect(decisions).toHaveLength(1);
  });

  it("assemblée annulée : refusée", async () => {
    expect((await approveBudget(S, "budget", "AGX")).error).toBe("L'assemblée générale est annulée : elle ne peut pas décider du budget");
  });

  it("soumission et rejet simultanés : le perdant est invité à recharger la page", async () => {
    const [a, b] = await Promise.all([submitBudget(S, "budget"), rejectBudget(S, "budget", "AG1")]);
    const loser = [a, b].find((r) => !r.success);
    expect([a, b].filter((r) => r.success)).toHaveLength(1);
    expect(decisions).toHaveLength(1);
    if (loser && budget.status === "SUBMITTED") expect(loser.error).toBe("Le budget a été modifié entre-temps : rechargez la page");
  });

  it("budget approuvé : ni rejet ni seconde approbation, la décision initiale est conservée", async () => {
    await approveBudget(S, "budget", "AG1");
    const first = { ...budget };
    expect((await rejectBudget(S, "budget", "AG2")).error).toBe("Ce budget est approuvé : sa décision ne peut plus être modifiée");
    expect((await approveBudget(S, "budget", "AG2")).error).toMatch(/déjà approuvé/);
    expect(budget).toEqual(first);
    expect(decisions).toHaveLength(1);
  });

  it("le rejet et l'approbation exigent le rôle administrateur de la société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    expect((await rejectBudget(S, "budget")).success).toBe(false);
    expect((await approveBudget(S, "budget")).success).toBe(false);
    expect(decisions).toHaveLength(0);
  });

  it("deux approbations simultanées : une seule décision enregistrée", async () => {
    const [a, b] = await Promise.all([approveBudget(S, "budget", "AG1"), approveBudget(S, "budget", "AG2")]);
    expect([a.success, b.success].filter(Boolean)).toHaveLength(1);
    expect(decisions).toHaveLength(1);
    expect(budget.approvedByAssemblyId).toBe(decisions[0]!.assemblyId);
  });
});

describe("Décision « lendemain » (17/12/2026) : assemblée tenue à partir du lendemain, jour civil de Paris", () => {
  afterEach(() => vi.useRealTimers());
  const at = (iso: string) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
  };

  it("assemblée du 17/12 à 18 h (Paris) : refusée le 17 à 20 h, acceptée le 18 à 0 h 00 (Paris)", async () => {
    assemblies.AGJ = { id: "AGJ", coproprieteId: "copro", date: new Date("2026-12-17T17:00:00Z"), status: "PLANNED" };
    at("2026-12-17T19:00:00Z");
    expect((await approveBudget(S, "budget", "AGJ")).error).toBe(
      "L'assemblée générale du 17/12/2026 n'est pas encore tenue : la décision pourra être enregistrée à partir du 18/12/2026, ou dès que l'assemblée aura été marquée comme tenue",
    );
    at("2026-12-17T22:59:59Z"); // 23 h 59 min 59 s à Paris
    expect((await rejectBudget(S, "budget", "AGJ")).success).toBe(false);
    at("2026-12-17T23:00:00Z"); // minuit à Paris
    expect((await approveBudget(S, "budget", "AGJ")).success).toBe(true);
  });

  it("assemblée saisie sans heure (minuit UTC) : reste sur son jour, acceptée le lendemain à minuit (Paris)", () => {
    const ag = { date: new Date("2026-12-17T00:00:00Z"), status: "PLANNED" };
    expect(assemblyNotHeldMessage(ag, new Date("2026-12-16T23:30:00Z"))).toMatch(/du 17\/12\/2026 .* à partir du 18\/12\/2026/);
    expect(assemblyNotHeldMessage(ag, new Date("2026-12-17T12:00:00Z"))).toMatch(/à partir du 18\/12\/2026/);
    expect(assemblyNotHeldMessage(ag, new Date("2026-12-17T23:00:00Z"))).toBeNull();
  });

  it("été (UTC+2) : assemblée du 30/06 à 23 h 30 (Paris), soit 21 h 30 UTC — acceptée à partir du 01/07 0 h (Paris)", () => {
    const ag = { date: new Date("2026-06-30T21:30:00Z"), status: "PLANNED" };
    expect(assemblyNotHeldMessage(ag, new Date("2026-06-30T21:59:00Z"))).toMatch(/du 30\/06\/2026 .* à partir du 01\/07\/2026/);
    expect(assemblyNotHeldMessage(ag, new Date("2026-06-30T22:00:00Z"))).toBeNull();
  });

  it("assemblée marquée terminée : acceptée le jour même ; annulée : toujours refusée", async () => {
    assemblies.AGT = { id: "AGT", coproprieteId: "copro", date: new Date("2026-12-17T08:00:00Z"), status: "COMPLETED" };
    assemblies.AGA = { id: "AGA", coproprieteId: "copro", date: new Date("2026-12-10T08:00:00Z"), status: "CANCELLED" };
    at("2026-12-17T10:00:00Z");
    expect((await approveBudget(S, "budget", "AGA")).error).toBe("L'assemblée générale est annulée : elle ne peut pas décider du budget");
    expect((await approveBudget(S, "budget", "AGT")).success).toBe(true);
  });
});

describe("« Marquer comme tenue »", () => {
  afterEach(() => vi.useRealTimers());
  let ag: { id: string; coproprieteId: string; date: Date; status: string };
  beforeEach(() => {
    ag = { id: "AGM", coproprieteId: "copro", date: new Date("2026-12-17T17:00:00Z"), status: "PLANNED" };
    db.coproAssembly.findFirst.mockImplementation((async () => ({ ...ag })) as never);
    db.coproAssembly.updateMany.mockImplementation((async ({ where, data }: { where: { status: string }; data: { status: string } }) => {
      if (where.status !== ag.status) return { count: 0 };
      Object.assign(ag, data);
      return { count: 1 };
    }) as never);
    openResolutions = 0;
    db.coproResolution.count.mockImplementation((async () => openResolutions) as never);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T19:00:00Z"));
  });
  let openResolutions = 0;

  it("résolutions encore ouvertes : refus, avec leur nombre, contrôlé au moment de l'écriture", async () => {
    openResolutions = 2;
    expect(await markAssemblyHeld(S, "AGM")).toEqual({
      success: false,
      error: "2 résolutions de cette assemblée sont encore ouvertes : clôturez-les (adoptées, rejetées ou ajournées) avant de marquer l'assemblée comme tenue",
    });
    openResolutions = 1;
    expect((await markAssemblyHeld(S, "AGM")).error).toMatch(/^Une résolution de cette assemblée est encore ouverte/);
    expect(db.coproResolution.count.mock.calls[0]![0]).toEqual({ where: { assemblyId: "AGM", status: "PENDING" } });
    expect(db.coproAssembly.updateMany).not.toHaveBeenCalled();
    expect(ag.status).toBe("PLANNED");
    openResolutions = 0;
    expect((await markAssemblyHeld(S, "AGM")).success).toBe(true);
  });

  it("administrateur, le jour de l'assemblée : statut Terminée, puis la décision est acceptée sans attendre le lendemain", async () => {
    expect(await markAssemblyHeld(S, "AGM")).toEqual({ success: true });
    expect(ag.status).toBe("COMPLETED");
    expect(db.coproAssembly.updateMany.mock.calls[0]![0]).toMatchObject({ where: { id: "AGM", status: "PLANNED" }, data: { status: "COMPLETED" } });
    expect((await approveBudget(S, "budget", "AGM")).success).toBe(true);
  });

  it("gestionnaire : refusé par le serveur", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    expect((await markAssemblyHeld(S, "AGM")).success).toBe(false);
    expect(db.coproAssembly.updateMany).not.toHaveBeenCalled();
  });

  it("assemblée d'un jour à venir, annulée ou déjà terminée : refusé", async () => {
    ag.date = new Date("2026-12-18T08:00:00Z");
    expect((await markAssemblyHeld(S, "AGM")).error).toMatch(/n'a pas encore eu lieu/);
    ag.date = new Date("2026-12-17T08:00:00Z");
    ag.status = "CANCELLED";
    expect((await markAssemblyHeld(S, "AGM")).error).toMatch(/annulée/);
    ag.status = "COMPLETED";
    expect((await markAssemblyHeld(S, "AGM")).error).toMatch(/déjà marquée comme tenue/);
    expect(db.coproAssembly.updateMany).not.toHaveBeenCalled();
  });

  it("deux demandes simultanées : une seule écriture", async () => {
    const [a, b] = await Promise.all([markAssemblyHeld(S, "AGM"), markAssemblyHeld(S, "AGM")]);
    expect([a, b].filter((r) => r.success)).toHaveLength(1);
    expect([a, b].find((r) => !r.success)?.error).toBe("L'assemblée générale est déjà marquée comme tenue");
  });

  it("course perdue contre une autre modification (statut relu autre que Terminée) : « modifiée entre-temps »", async () => {
    db.coproAssembly.updateMany.mockResolvedValue({ count: 0 } as never);
    db.coproAssembly.findFirst
      .mockResolvedValueOnce({ ...ag } as never)
      .mockResolvedValueOnce({ ...ag, status: "CANCELLED" } as never);
    expect((await markAssemblyHeld(S, "AGM")).error).toBe("L'assemblée générale a été modifiée entre-temps : rechargez la page");
  });
});
