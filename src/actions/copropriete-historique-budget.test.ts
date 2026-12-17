// Historique des décisions sur un budget de copropriété (décision de
// l'utilisateur du 17/12/2026) : soumission, approbation, rejet, réapprobation
// par une assemblée ultérieure, trace conservée.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock as db } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { UserRole } from "@/generated/prisma/client";
import { approveBudget, rejectBudget, submitBudget } from "@/actions/copropriete";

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
    expect((await approveBudget(S, "budget", "AGF")).error).toMatch(/n'a pas encore été tenue/);
    expect((await rejectBudget(S, "budget", "AGF")).error).toMatch(/n'a pas encore été tenue/);
    await rejectBudget(S, "budget", "AG1");
    expect((await approveBudget(S, "budget", "AGF")).error).toMatch(/n'a pas encore été tenue/);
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
