// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createPgliteDatabase } from "@/test/pglite-database";
import { defaults, calculate } from "./model";
import { runTreasuryWatch } from "./monitor";
import { treasurySource } from "./source";
import { decideTreasuryArbitrage, treasuryDashboard } from "@/actions/treasury";

const state = vi.hoisted(() => ({ db: null as unknown, user: "m", send: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/email", () => ({ sendMail: state.send }));
vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://fictive.invalid" } }));
vi.mock("@/lib/auth-session", () => ({ getFullSession: async () => ({ user: { id: state.user } }) }));

it("décision bilatérale, deux relevés distincts et extinction du suivi", async () => {
  const pg = await createPgliteDatabase();
  const db = pg.prisma;
  state.db = db;
  const now = new Date("2026-03-10T10:00:00Z");
  state.send.mockResolvedValue({ success: true });
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    for (const id of ["m", "one"])
      await db.user.create({ data: { id, email: id + "@example.invalid", passwordHash: "fixture" } });
    for (const id of ["A", "B"]) {
      await db.society.create({
        data: {
          id,
          name: "Fictive " + id,
          legalForm: "SCI",
          addressLine1: "Test",
          city: "Test",
          postalCode: "00000",
          taxRegime: "IS",
          vatRegime: "TVA",
        },
      });
      await db.userSociety.create({ data: { userId: "m", societyId: id, role: "GESTIONNAIRE" } });
      await db.bankAccount.create({
        data: {
          id,
          societyId: id,
          bankName: "Fictive",
          accountName: "Courant",
          ibanEncrypted: "fixture",
          initialBalance: 1000,
          currentBalance: 1000,
          lastSyncAt: now,
        },
      });
      await db.treasuryPlan.create({
        data: {
          societyId: id,
          settings: {
            ...defaults,
            ceiling: 30000,
            convention: "Test",
            accounts: [{ id, default: true, blocked: 0, fixed: id === "A" ? 40000 : 0 }],
          },
        },
      });
    }
    await db.userSociety.create({ data: { userId: "one", societyId: "A", role: "GESTIONNAIRE" } });
    const run = () => runTreasuryWatch(new Date());
    await run();
    await run();
    const rows = await db.treasuryArbitrage.findMany();
    expect(rows).toHaveLength(1);
    const { id } = rows[0];
    const input = { id, action: "APPROVE" as const, sourceAccount: "B", targetAccount: "A" };
    state.user = "one";
    expect((await treasuryDashboard("A"))?.deals).toEqual([]);
    expect((await decideTreasuryArbitrage(input)).error).toBeTruthy();
    state.user = "m";
    expect((await decideTreasuryArbitrage({ ...input, sourceAccount: "A" })).error).toBeTruthy();
    expect(await decideTreasuryArbitrage(input)).toMatchObject({ state: "APPROVED" });
    expect((await decideTreasuryArbitrage(input)).error).toBeTruthy();
    expect(await db.bankTransaction.count()).toBe(0);
    const source = (id: string) => treasurySource(id, new Date(), false);
    expect(calculate([await source("B")], "2026-03-10", {}, false, true).projection[0].balance).toBe(80000);
    const insert = async (account: string, tx: string, amount: number, reference: string) => {
      await db.bankTransaction.create({
        data: {
          id: tx,
          bankAccountId: account,
          transactionDate: new Date(),
          label: "Virement",
          amount,
          reference,
          externalId: tx,
          importBatch: "sync-test",
        },
      });
      await db.bankAccount.update({
        where: { id: account },
        data: { currentBalance: { increment: amount } },
      });
    };
    await insert("B", "debit", -200, id);
    vi.setSystemTime(new Date(+now + 86400000));
    await run();
    const deal = () => db.treasuryArbitrage.findUniqueOrThrow({ where: { id } });
    expect(await deal()).toMatchObject({ state: "PARTIAL", debit: "debit", credit: null });
    expect(state.send.mock.calls.filter((c) => c[0] === "m@example.invalid").at(-1)?.[2]).toContain(
      "Crédit attendu",
    );
    expect((await decideTreasuryArbitrage({ id, action: "CANCEL" })).error).toBeTruthy();
    await insert("A", "another", 200, "unrelated");
    await run();
    expect((await deal()).state).toBe("PARTIAL");
    expect(
      (await decideTreasuryArbitrage({ id, action: "LINK", leg: "credit", transactionId: "debit" })).error,
    ).toBeTruthy();
    await insert("A", "credit", 200, id);
    await run();
    await run();
    expect(await deal()).toMatchObject({ state: "DONE", credit: "credit", debit: "debit" });
    const group = calculate([await source("A"), await source("B")], "2026-03-11", {}, false, true);
    expect(group.future).toHaveLength(0);
    expect(group.details.filter((r) => r.actual && r.eliminated)).toHaveLength(2);
    expect(group.initial).toBe(220000);
    expect(await db.bankTransaction.count()).toBe(3);
    state.user = "one";
    const terms = {
      rateBps: 365,
      basis: 365 as const,
      duration: 10,
      priority: "interest" as const,
      afterDue: "continue" as const,
    };
    expect((await decideTreasuryArbitrage({ id, action: "TERMS", terms })).error).toBeTruthy();
    state.user = "m";
    expect((await decideTreasuryArbitrage({ id, action: "TERMS", terms })).error).toBe("");
    expect((await decideTreasuryArbitrage({ id, action: "TERMS", terms })).error).toBeTruthy();
    const advance = async () => (await treasuryDashboard("A"))!.deals.find((d) => d.id === id)!.advance!;
    expect((await advance()).balance?.start).toBe("2026-03-11");
    // Nouvelle tension. Une référence absente exige la sélection explicite du relevé.
    const plan = async (fixed: number) =>
      db.treasuryPlan.update({
        where: { societyId: "A" },
        data: {
          settings: {
            ...defaults,
            ceiling: 30000,
            convention: "Test",
            accounts: [{ id: "A", default: true, blocked: 0, fixed }],
          },
        },
      });
    await plan(50000);
    await run();
    const next = await db.treasuryArbitrage.findFirstOrThrow({ where: { state: "PROPOSED" } });
    await plan(40000);
    expect((await decideTreasuryArbitrage({ ...input, id: next.id })).error).toBeTruthy();
    await plan(50000);
    expect((await decideTreasuryArbitrage({ ...input, id: next.id })).state).toBe("APPROVED");
    await insert("B", "manual", -100, "missing");
    await insert("A", "second", 100, next.id);
    await run();
    expect(
      (await decideTreasuryArbitrage({ id: next.id, action: "LINK", leg: "debit", transactionId: "manual" }))
        .state,
    ).toBe("DONE");
    await plan(60000);
    await run();
    const rejected = await db.treasuryArbitrage.findFirstOrThrow({ where: { state: "PROPOSED" } });
    expect((await decideTreasuryArbitrage({ id: rejected.id, action: "REFUSE" })).state).toBe("REFUSED");
    await run();
    expect(await db.treasuryArbitrage.count({ where: { state: "PROPOSED" } })).toBe(0);
    expect(await db.bankTransaction.count()).toBe(5);
    await plan(59000);
    await run();
    const conflict = await db.treasuryArbitrage.findFirstOrThrow({ where: { state: "PROPOSED" } });
    expect((await decideTreasuryArbitrage({ ...input, id: conflict.id })).state).toBe("APPROVED");
    await insert("B", "first", -270, conflict.id);
    await insert("B", "extra", -270, conflict.id);
    await run();
    expect(await db.treasuryArbitrage.findUnique({ where: { id: conflict.id } })).toMatchObject({
      state: "REVIEW",
      debit: null,
      credit: null,
    });
  } finally {
    vi.useRealTimers();
    await pg.close();
  }
}, 120000);
