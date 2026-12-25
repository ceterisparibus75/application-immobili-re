// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createPgliteDatabase } from "@/test/pglite-database";
import { defaults, calculate } from "@/lib/treasury/model";
import { treasuryDashboard, saveTreasuryPlan } from "./treasury";
import { importBankStatement } from "./bank";
import { insertSyncedTransactions } from "@/lib/bank-sync";

const state = vi.hoisted(() => ({ db: null as unknown, user: "test-user" }));
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/auth-session", () => ({
  getFullSession: async () => (state.user ? { user: { id: state.user } } : null),
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));
vi.mock("@/lib/transaction-auto-tag", () => ({ applyAutoTag: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

it("contrôle le périmètre, le rejeu des opérations et la concurrence des réglages", async () => {
  const pg = await createPgliteDatabase();
  const db = pg.prisma;
  state.db = db;
  try {
    for (const id of ["A", "B", "C", "D"]) {
      await db.society.create({
        data: {
          id,
          name: "Test " + id,
          legalForm: "SCI",
          addressLine1: "Fictif",
          city: "Test",
          postalCode: "00000",
          taxRegime: "IS",
          vatRegime: "TVA",
          ownerId: id === "A" ? "test-user" : null,
        },
      });
      await db.bankAccount.create({
        data: {
          id,
          societyId: id,
          bankName: "Fictive",
          accountName: "Test",
          ibanEncrypted: "fixture",
          initialBalance: 1000,
          currentBalance: 1000,
        },
      });
    }
    await db.userSociety.createMany({
      data: [
        { userId: "test-user", societyId: "B", role: "GESTIONNAIRE" },
        {
          userId: "test-user",
          societyId: "D",
          role: "COMPTABLE",
          modulePermissions: { comptabilite: ["read"], banque: [] },
        },
      ],
    });
    expect(await treasuryDashboard("C")).toBeNull();
    expect(await treasuryDashboard("D")).toBeNull();
    expect((await saveTreasuryPlan("C", 0, defaults)).error).toBeTruthy();
    expect((await saveTreasuryPlan("B", 0, defaults)).error).toBeTruthy();
    const planned = [20, 35].map((n, i) => ({
      id: "test" + i,
      day: "2024-03-04",
      kind: "exceptional",
      amount: -n * 100,
      label: "Même fournisseur",
      account: "A",
      fees: 0,
      match: "test" + i,
      building: "",
      pair: "",
      proof: "",
      reserved: i === 0,
    }));
    expect(
      (await saveTreasuryPlan("A", 0, { ...defaults, events: [{ ...planned[0], account: "C" }] })).error,
    ).toBeTruthy();
    expect(await saveTreasuryPlan("A", 0, { ...defaults, events: planned })).toEqual({ error: "" });
    expect((await saveTreasuryPlan("A", 0, defaults)).error).toContain("modifiées");
    const initial = await treasuryDashboard("A");
    expect(initial?.entities.map((s) => [s.id, s.edit])).toEqual([
      ["A", true],
      ["B", false],
    ]);
    expect(
      calculate(initial!.entities, initial!.today, { entity: "A" }, false, true).projection[0].balance,
    ).toBe(94500);
    for (const id of ["A", "C"])
      await db.supplierInvoice.create({
        data: {
          id: "due-" + id,
          societyId: id,
          status: "VALIDATED",
          fileName: "test.pdf",
          fileUrl: "fixture",
          storagePath: "fixture-" + id,
          bankAccountId: id,
          amountTTC: 20,
          dueDate: new Date("2024-03-04"),
        },
      });
    const net = {
      ...defaults,
      accounts: [{ id: "A", blocked: 0, fixed: 0, default: true, netOfHolds: true }],
      events: [{ ...planned[0], covers: "due-A" }, planned[1]],
    };
    expect(
      (await saveTreasuryPlan("A", 1, { ...net, events: [{ ...planned[0], covers: "due-C" }] })).error,
    ).toBeTruthy();
    expect(
      (await saveTreasuryPlan("A", 1, { ...net, events: [{ ...planned[1], covers: "due-A" }] })).error,
    ).toBeTruthy();
    await db.bankAccount.update({ where: { id: "A" }, data: { currentBalance: 980 } });
    expect(await saveTreasuryPlan("A", 1, net)).toEqual({ error: "" });
    const available = async () => {
      const snapshot = (await treasuryDashboard("A"))!;
      return calculate(snapshot.entities, snapshot.today, { entity: "A" }, false, true);
    };
    const before = await available();
    expect(before.initial).toBe(98000);
    expect(before.projection[0].balance).toBe(94500);
    expect(before.future.map((r) => r.id)).toEqual(["test1"]);
    await db.bankAccount.update({ where: { id: "A" }, data: { syncResumeOffset: 1 } });
    expect((await available()).initial).toBeNull();
    await db.bankAccount.update({ where: { id: "A" }, data: { syncResumeOffset: null } });
    const file = planned.map((e) => ({
      transactionDate: e.day,
      label: e.label,
      amount: e.amount / 100,
      reference: e.match,
    }));
    const imported = await importBankStatement("A", "A", file);
    expect(imported.data?.imported).toBe(2);
    const replay = await insertSyncedTransactions(
      "A",
      file.map((e) => ({
        ...e,
        bankAccountId: "A",
        externalId: e.reference,
        category: null,
        transactionDate: new Date(e.transactionDate),
        valueDate: null,
        importBatch: "sync-test",
      })),
      true,
    );
    expect(replay).toEqual({ imported: 0, insertedCents: 0 });
    const after = await treasuryDashboard("A");
    const r = calculate(after!.entities, after!.today, { entity: "A" }, false, true);
    expect(r.details.filter((t) => t.actual).map((t) => t.day)).toEqual(["2024-03-04", "2024-03-04"]);
    expect(r.initial).toBe(94500);
    expect(r.accounts[0]).toMatchObject({ reserved: 0, holdCount: 0, gap: 0 });
    expect(await db.bankTransaction.count()).toBe(2);
    expect(r.future).toHaveLength(0);
    expect((await db.bankAccount.findUniqueOrThrow({ where: { id: "C" } })).currentBalance).toBe(1000);
    state.user = "";
    expect(await treasuryDashboard("A")).toBeNull();
  } finally {
    await pg.close();
  }
}, 120000);
