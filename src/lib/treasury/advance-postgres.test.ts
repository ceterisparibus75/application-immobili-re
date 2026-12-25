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
            terms: {
              rateBps: 100,
              basis: 365,
              duration: 10,
              priority: "interest",
              afterDue: "continue",
              variable: {
                index: "Fictif",
                floor: 0,
                cap: 600,
                fixings: [{ from: "2026-03-11", until: "2026-03-15", milli: 2650 }],
              },
              late: { trigger: "notice", rateBps: 365, first: false, fee: 100, grace: 0 },
            },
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
    await day(5);
    expect((await advance()).balance).toBeNull();
    expect(state.send.mock.calls.at(-1)?.[2]).toContain("Indice manquant");
    const fixing = {
      id,
      action: "FIXING" as const,
      fixing: { from: "2026-03-15", until: "2026-03-16", milli: 2650 },
    };
    state.user = "one";
    expect((await decideTreasuryArbitrage(fixing)).error).toBeTruthy();
    state.user = "m";
    expect((await decideTreasuryArbitrage(fixing)).error).toBe("");
    expect((await decideTreasuryArbitrage(fixing)).error).toBeTruthy();
    const auto = {
      id,
      action: "AUTOMATE" as const,
      policy: { series: "DFR" as const, cadence: "daily" as const, lag: 0, maxJumpBps: 50 },
    };
    state.user = "one";
    expect((await decideTreasuryArbitrage(auto)).error).toBeTruthy();
    state.user = "m";
    expect((await decideTreasuryArbitrage(auto)).error).toBe("");
    expect((await decideTreasuryArbitrage(auto)).error).toBeTruthy();
    const request = vi.fn().mockRejectedValue(Error("offline"));
    vi.stubGlobal("fetch", request);
    await day(6);
    expect(request).toHaveBeenCalledTimes(2);
    expect(state.send.mock.calls.at(-1)?.[2]).toContain("BCE indisponibles");
    const csv = [
      "KEY,TIME_PERIOD,OBS_VALUE,UNIT,UNIT_MULT,OBS_STATUS",
      ...Array.from(
        { length: 10 },
        (_, i) => "FM.D.U2.EUR.4F.KR.DFR.LEV,2026-03-" + (16 + i) + ",2.65,PCPA,0,A",
      ),
    ].join("\n");
    request.mockImplementation(async () => new Response(csv));
    await day(7);
    await day(7);
    expect((await advance()).terms?.variable?.fixings).toHaveLength(5);
    expect((await advance()).terms?.sync?.issue).toBeUndefined();
    request.mockImplementationOnce(async () => new Response(csv.replace("2.65", "2.66")));
    await day(8);
    expect(state.send.mock.calls.at(-1)?.[2]).toContain("Correction BCE");
    expect((await advance()).terms?.variable?.fixings[2].milli).toBe(2650);
    // Simuler une convention quotidienne distincte sur la même fixture bancaire.
    const original = (await advance()).terms!;
    const daily = {
      ...original,
      variable: {
        ...original.variable!,
        policy: { ...auto.policy, series: "FIX3M", lag: 2 },
        fixings: original.variable!.fixings.slice(0, 2),
      },
      sync: { checkedAt: new Date().toISOString(), observations: {} },
    };
    await db.treasuryArbitrage.update({ where: { id }, data: { terms: daily } });
    vi.stubEnv("EURIBOR_DAILY_LICENSED", "false");
    state.send.mockClear();
    const afternoon = new Date("2026-03-20T14:45:00Z");
    await runTreasuryWatch(afternoon, true);
    await runTreasuryWatch(afternoon, true);
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send.mock.calls[0][0]).toBe("m@example.invalid");
    expect(state.send.mock.calls[0][2]).toContain("licence EMMI");
    vi.stubEnv("EURIBOR_DAILY_LICENSED", "true");
    const key = "BBIG1.D.D0.EUR.MMKT.EURIBOR.M03.BID._Z";
    const rates = [
      "," + key + "," + key + "_FLAGS",
      "unit,% p.a.,",
      "unit multiplier,One,",
      ...[12, 13, 16, 17, 18].map((d) => "2026-03-" + d + ",2.650,"),
    ].join("\n");
    request.mockImplementation(
      async (url: string) =>
        new Response(
          url.includes("bundesbank")
            ? rates
            : '<Report Name="euribor_korot_' +
                (url.includes("today_xml") ? "today_xml" : "xml_short") +
                '_en"><data><period_Collection><period value="2026-03-18"><' +
                (url.includes("today_xml") ? "matrix1_Title_Collection" : "col_grp_currency_Collection") +
                '><rate name="3 month (act/360)"><intr value="2.650"/></rate></' +
                (url.includes("today_xml") ? "matrix1_Title_Collection" : "col_grp_currency_Collection") +
                "></period></period_Collection></data></Report>",
        ),
    );
    await runTreasuryWatch(new Date("2026-03-20T18:45:00Z"), true);
    expect((await advance()).terms?.sync?.issue).toBeUndefined();
    expect((await advance()).terms?.sync?.observations["2026-03-16"].source).toBe("Bundesbank");
    expect(state.send).toHaveBeenCalledTimes(1);
    await db.treasuryArbitrage.update({ where: { id }, data: { terms: original } });
    request.mockImplementation(async () => new Response(csv));
    await day(10);
    const notice = { id, action: "NOTICE" as const, notice: "2026-03-21" };
    expect((await decideTreasuryArbitrage({ ...notice, notice: "2026-03-22" })).error).toBeTruthy();
    expect((await decideTreasuryArbitrage(notice)).error).toBe("");
    expect((await decideTreasuryArbitrage(notice)).error).toBeTruthy();
    expect((await advance()).balance?.total).toBe(20020);
    const first = (await advance()).next;
    await insert("A", "retour1", -100.2, first);
    expect((await advance()).balance?.principal).toBe(20000);
    await insert("B", "entree1", 100.2, first);
    await day(11);
    expect((await advance()).balance).toMatchObject({
      principal: 10000,
      interest: 1,
      paidInterest: 20,
      penalty: 101,
      total: 10102,
    });
    expect(state.send.mock.calls.at(-1)?.[2]).toContain("Échéance dépassée");
    const second = (await advance()).next;
    expect(second).not.toBe(first);
    await insert("A", "retour2", -101.02, second);
    await insert("B", "entree2", 101.02, "sans-code");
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
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    await pg.close();
  }
}, 120000);
