// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { getMyPreferences, saveNotificationPreferences } from "@/actions/user-preferences";

const session = vi.hoisted(() => ({ user: "alice", db: null as unknown, audit: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return session.db; } }));
vi.mock("@/lib/action-auth", () => ({ requireAuthenticatedActionContext: async () => ({ userId: session.user }) }));
vi.mock("@/lib/audit", () => ({ createAuditLogsForUserSocieties: session.audit }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let pg: PgliteDatabase;
beforeAll(async () => {
  pg = await createPgliteDatabase();
  session.db = pg.prisma;
  for (const id of ["alice", "bob"]) {
    await pg.prisma.user.create({ data: { id, email: id + "@example.test", name: id, passwordHash: "fixture" } });
  }
}, 60000);
afterAll(async () => { await pg?.close(); });

it("deux brouillons divergents, un seul journal, nouvelle lecture et reprise explicite", async () => {
  const expected = (await getMyPreferences()).data!;
  const weekly = { expected, digestFrequency: "weekly" as const, notificationPreferences: {} };
  const muted = { ...weekly, digestFrequency: "daily" as const, notificationPreferences: { WORK_ITEM_ASSIGNED: { inApp: false } } };
  const results = await Promise.all([saveNotificationPreferences(weekly), saveNotificationPreferences(muted)]);
  expect(results.map(r => r.outcome).sort()).toEqual(["conflict", "written"]);
  expect(session.audit).toHaveBeenCalledTimes(1);
  const latest = (await getMyPreferences()).data!;
  expect(results.find(r => !r.success)?.data).toEqual(latest);
  expect(latest).toMatchObject(results[0].success
    ? { digestFrequency: "weekly", notificationPreferences: {} }
    : { digestFrequency: "daily", notificationPreferences: muted.notificationPreferences });
  const merged = { ...muted, digestFrequency: "weekly" as const, expected: latest };
  expect((await saveNotificationPreferences(merged)).outcome).toBe("written");
  expect((await saveNotificationPreferences(merged)).outcome).toBe("unchanged");
  expect(session.audit).toHaveBeenCalledTimes(2);
  expect((await getMyPreferences()).data).toMatchObject({ digestFrequency: "weekly", notificationPreferences: muted.notificationPreferences });
}, 20000);

it("interdit un brouillon d’un autre compte même à réglages identiques", async () => {
  session.user = "bob";
  session.audit.mockClear();
  const before = (await getMyPreferences()).data!;
  const result = await saveNotificationPreferences({
    expected: { ...before, accountId: "alice" }, digestFrequency: "none", notificationPreferences: {},
  });
  expect(result.success).toBe(false);
  expect((await getMyPreferences()).data).toEqual(before);
  expect(session.audit).not.toHaveBeenCalled();
});
