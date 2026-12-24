// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createPgliteDatabase } from "@/test/pglite-database";
import { defaults } from "./model";
import { runTreasuryWatch } from "./monitor";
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

it("fige les conditions, relance et arrête les rappels après rapprochement complet", async () => {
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
            terms: { rateBps: 365, basis: 365, duration: 10, priority: "interest", afterDue: "continue" },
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
    const bPlan = await db.treasuryPlan.findUniqueOrThrow({ where: { societyId: "B" } });
    await db.treasuryPlan.update({
      where: { societyId: "B" },
      data: { settings: { ...defaults, ceiling: 30000, convention: "Test" } },
    });
    expect((await decideTreasuryArbitrage(input)).error).toBeTruthy();
    await db.treasuryPlan.update({ where: { societyId: "B" }, data: { settings: bPlan.settings! } });
    expect(await decideTreasuryArbitrage(input)).toMatchObject({ state: "APPROVED" });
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
    await insert("A", "credit", 200, id);
    await run();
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

    expect((await decideTreasuryArbitrage({ id, action: "TERMS", terms })).error).toBeTruthy();
    const advance = async () => (await treasuryDashboard("A"))!.deals.find((d) => d.id === id)!.advance!;
    expect((await advance()).balance?.start).toBe("2026-03-11");

    await db.treasuryPlan.updateMany({ data: { settings: defaults } });
    const day = async (n: number) => {
      vi.setSystemTime(new Date(+now + (n + 1) * 86400000));
      await run();
    };
    state.send.mockClear();
    await day(2);
    expect(state.send).not.toHaveBeenCalled();
    await day(3);
    await day(3);
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send.mock.calls[0][2]).toContain("sept jours");
    await day(10);
    expect((await advance()).balance?.total).toBe(20020);
    const first = (await advance()).next;
    await insert("A", "retour1", -100.2, first);
    expect((await advance()).balance?.principal).toBe(20000);
    await insert("B", "entree1", 100.2, first);
    await day(11);
    expect((await advance()).balance).toMatchObject({ principal: 10000, interest: 1, paidInterest: 20 });
    expect(state.send.mock.calls.at(-1)?.[2]).toContain("Échéance dépassée");
    const second = (await advance()).next;
    expect(second).not.toBe(first);
    await insert("A", "retour2", -100.01, second);
    await insert("B", "entree2", 100.01, "sans-code");
    expect((await advance()).settled).toBe(false);
    const link = { id, action: "REPAY" as const, repayment: { debit: "retour2", credit: "entree2" } };
    state.user = "one";
    expect((await decideTreasuryArbitrage(link)).error).toBeTruthy();
    state.user = "m";
    expect(
      (await decideTreasuryArbitrage({ ...link, repayment: { debit: "retour2", credit: "entree1" } })).error,
    ).toBeTruthy();
    expect((await decideTreasuryArbitrage(link)).error).toBe("");
    expect((await decideTreasuryArbitrage(link)).error).toBeTruthy();
    state.send.mockClear();
    await day(12);
    await day(13);
    expect((await advance()).settled).toBe(true);
    expect(state.send).not.toHaveBeenCalled();
    expect((await advance()).balance?.history).toHaveLength(2);
    expect(await db.bankTransaction.count()).toBe(6);
  } finally {
    vi.useRealTimers();
    await pg.close();
  }
}, 120000);
