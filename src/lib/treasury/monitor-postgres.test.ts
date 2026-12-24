// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createPgliteDatabase } from "@/test/pglite-database";
import { defaults } from "./model";
import { runTreasuryWatch } from "./monitor";
import { GET } from "@/app/api/cron/treasury-watch/route";

const state = vi.hoisted(() => ({ db: null as unknown, send: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/email", () => ({ sendMail: state.send }));
vi.mock("@/lib/env", () => ({ env: { CRON_SECRET: "test-only", AUTH_URL: "https://fictive.invalid" } }));

it("contrôle le cron, les accès et préférences, la déduplication et la fin des rappels", async () => {
  const pg = await createPgliteDatabase();
  const db = pg.prisma;
  state.db = db;
  state.send.mockResolvedValue({ success: true });
  const now = new Date("2026-03-10T07:45:00Z");
  try {
    for (const id of ["manager", "denied", "disabled", "optout", "reader"]) {
      await db.user.create({
        data: {
          id,
          email: id + "@example.invalid",
          passwordHash: "fixture",
          isActive: id !== "disabled",
          notificationPreferences: id === "optout" ? { TREASURY_RESERVE: { email: false } } : {},
        },
      });
    }
    for (const id of ["A", "B", "C", "DEMO", "HIDDEN"]) {
      await db.society.create({
        data: {
          id,
          name: "Fictive <" + id + ">",
          legalForm: "SCI",
          addressLine1: "Test",
          city: "Test",
          postalCode: "00000",
          taxRegime: "IS",
          vatRegime: "TVA",
          isDemo: id === "DEMO",
        },
      });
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
            ceiling: 12000,
            convention: "Test",
            accounts: [{ id, default: true, blocked: 0, fixed: ["A", "DEMO"].includes(id) ? 40000 : 0 }],
          },
        },
      });
      if (id !== "HIDDEN")
        await db.userSociety.create({
          data: {
            userId: "manager",
            societyId: id,
            role: "GESTIONNAIRE",
            ...(id === "C" && { modulePermissions: { banque: [] } }),
          },
        });
    }
    for (const userId of ["denied", "disabled", "optout", "reader"])
      await db.userSociety.create({
        data: {
          userId,
          societyId: "A",
          role: userId === "reader" ? "COMPTABLE" : "GESTIONNAIRE",
          ...(userId === "denied" && { modulePermissions: { banque: [] } }),
        },
      });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const call = (auth: string) =>
      GET(
        new Request("https://fictive.invalid/api/cron/treasury-watch", { headers: { authorization: auth } }),
      );
    expect((await call("wrong")).status).toBe(401);
    expect(await (await call("Bearer test-only")).json()).toMatchObject({
      checked: 4,
      atRisk: 1,
      succeeded: 1,
      failed: 0,
    });
    expect(state.send).toHaveBeenCalledTimes(1);
    const [to, , html] = state.send.mock.calls[0];
    expect(to).toBe("manager@example.invalid");
    expect(html).toContain("Fictive &lt;A&gt;");
    expect(html).toContain("Fictive &lt;B&gt;");
    expect(html).toContain("120,00");
    expect(html).not.toMatch(/HIDDEN|DEMO|&lt;C&gt;|<A>/);
    expect((await runTreasuryWatch(now)).succeeded).toBe(0);
    expect(state.send).toHaveBeenCalledTimes(1);
    state.send.mockResolvedValueOnce({ success: false });
    expect((await runTreasuryWatch(new Date(+now + 86400000))).failed).toBe(1);
    expect((await runTreasuryWatch(new Date(+now + 2 * 86400000))).succeeded).toBe(1);
    await db.treasuryPlan.update({ where: { societyId: "A" }, data: { settings: defaults } });
    expect((await runTreasuryWatch(new Date(+now + 3 * 86400000))).atRisk).toBe(0);
    expect(state.send).toHaveBeenCalledTimes(3);
    expect(await db.bankTransaction.count()).toBe(0);
  } finally {
    vi.useRealTimers();
    await pg.close();
  }
}, 120000);
