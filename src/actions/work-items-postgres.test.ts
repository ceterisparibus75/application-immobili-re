// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "@/test/pglite-database";
import { assignWorkItem, setWorkItemState } from "./work-items";
import { countOpenWorkItems, fetchWorkItems } from "@/lib/work-queue";

const holder = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return holder.prisma; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "marie" }),
  UnauthenticatedActionError: class extends Error {},
}));
vi.mock("@/lib/permissions", () => ({
  hasMinRole: () => true,
  getEffectivePermissions: async () => ({ role: "GESTIONNAIRE", permissions: { dashboard: ["read"], locataires: ["read", "write"] } }),
  ForbiddenError: class extends Error {},
}));

let pg: PgliteDatabase;
const itemKey = "candidate_active:c";
beforeAll(async () => {
  pg = await createPgliteDatabase();
  holder.prisma = pg.prisma;
  const sql = readFileSync("scripts/20261226_work_item_state.sql", "utf8");
  expect(sql).toBe(readFileSync("prisma/migrations/20261227060000_work_item_state/migration.sql", "utf8"));
  await pg.db.exec(sql);
  await pg.prisma.candidate.create({ data: { id: "c", societyId: "s", firstName: "Camille", lastName: "Test" } });
  await pg.prisma.user.create({ data: { id: "marie", name: "Marie", email: "marie@example.test", passwordHash: "fixture" } });
  await pg.prisma.userSociety.create({ data: { userId: "marie", societyId: "s", role: "GESTIONNAIRE" } });
}, 240_000);
afterAll(async () => { await pg?.close(); });

it("réaffecte, conserve le motif et protège le travail effectué après une réponse perdue", async () => {
  const personal = { societyId: "s", itemKey, itemType: "candidate_active" };
  await pg.prisma.workItemState.create({ data: { ...personal, userId: "jean", status: "DONE" } });
  const assign = (expectedAssignmentId: string | null) =>
    assignWorkItem("s", { itemKey, assigneeId: "marie", expectedAssignmentId });
  expect(await assign(null)).toMatchObject({ success: true });
  const first = (await fetchWorkItems("s", "marie"))[0].assignedTo!.id;
  expect(await setWorkItemState("s", { itemKey, action: "ignore", reason: "déjà appelé" })).toMatchObject({ success: true });
  expect(await countOpenWorkItems("s", "marie")).toBe(0);
  expect(await assign(first)).toMatchObject({ success: true });
  expect(await countOpenWorkItems("s", "marie")).toBe(1);
  expect(await countOpenWorkItems("s", "jean")).toBe(0);
  expect(await pg.prisma.workItemState.findFirst({ where: { userId: "marie", status: "ARCHIVED_IGNORED" } }))
    .toMatchObject({ reason: "déjà appelé" });
  expect(await setWorkItemState("s", { itemKey, action: "done" })).toMatchObject({ success: true });
  expect(await assign(first)).toMatchObject({ success: false });
  expect(await countOpenWorkItems("s", "marie")).toBe(0);
});

it("garantit les deux index partiels en base", async () => {
  // Contrôler les violations directement dans le moteur. Le pont socket
  // PGlite peut fermer la connexion après une première erreur attendue.
  const insert = (id: string, user: string, status: string) => pg.db.query(
    `INSERT INTO "WorkItemState" (id, "updatedAt", "societyId", "itemKey", "itemType", "userId", status)
     VALUES ($1, now(), 's', 'ticket_open:t', 'ticket_open', $2, $3)`,
    [id, user, status],
  );
  await insert("a", "marie", "ASSIGNED");
  await insert("b", "jean", "DONE");
  await expect(insert("c", "jean", "ASSIGNED")).rejects.toMatchObject({
    code: "23505", constraint: "WorkItemState_one_assigned_per_item",
  });
  await expect(insert("d", "jean", "IGNORED")).rejects.toMatchObject({
    code: "23505", constraint: "WorkItemState_one_personal_state_per_user",
  });
});
