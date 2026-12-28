// @vitest-environment node
import { beforeAll, afterAll, vi, it, expect } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { assignWorkItem, setWorkItemState } from "@/actions/work-items";
import { watchedAssignments, workQueueCounts, countOpenWorkItems } from "@/lib/work-queue";
import { renewLease } from "@/actions/lease-amendment";
import { rejectRevision } from "@/actions/rent-revision-mutations";
import Page from "@/app/(app)/a-traiter/page";
import { WorkItemRow } from "@/app/(app)/a-traiter/_components/work-item-row";
import { WorkExecution } from "@/app/(app)/a-traiter/_components/work-execution";
const state = vi.hoisted(() => ({ user: "alice", db: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: state.user } }) }));
vi.mock("@/lib/auth-session", () => ({ getFullSession: async () => ({ user: { id: state.user } }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-society-id": "s" }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/webhooks/delivery", () => ({ emitWebhookEvent: vi.fn() }));
let pg: PgliteDatabase, lease: string, rev: string;
const end = new Date(Date.now() + 30 * 86400000);
const key = () => "lease_expiring:" + lease;
const assign = (itemKey: string, assigneeId: string | null, expectedAssignmentId: string | null = null) =>
  assignWorkItem("s", { itemKey, assigneeId, expectedAssignmentId });
const page = (action?: string, volet = "assignees") =>
  Page({ searchParams: Promise.resolve({ volet, action }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function nodes(tree: any, type: any): any[] {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap((x) => nodes(x, type));
  return tree.type === type ? [tree.props] : nodes(tree.props?.children, type);
}
beforeAll(async () => {
  pg = await createPgliteDatabase();
  const db = (state.db = pg.prisma);
  await pg.db.exec("SET session_replication_role = origin");
  for (const id of ["alice", "bob", "reader", "withoutDashboard", "other"])
    await db.user.create({ data: { id, email: id + "@example.test", name: id, passwordHash: "fixture" } });
  const address = { addressLine1: "2 rue Exemple", city: "Lyon", postalCode: "69001" };
  await db.society.create({
    data: {
      id: "s",
      ownerId: "alice",
      name: "Test",
      ...address,
      legalForm: "SAS",
      taxRegime: "IS",
      vatRegime: "TVA",
    },
  });
  for (const userId of ["bob", "reader", "withoutDashboard"])
    await db.userSociety.create({
      data: {
        societyId: "s",
        userId,
        role: userId === "reader" ? "LECTURE" : "GESTIONNAIRE",
        ...(userId === "withoutDashboard" ? { modulePermissions: { baux: ["read", "write"] } } : {}),
      },
    });
  const building = await db.building.create({
    data: { societyId: "s", name: "Test", ...address, country: "France", buildingType: "BUREAU" },
  });
  const lot = await db.lot.create({
    data: { buildingId: building.id, number: "01", lotType: "BUREAUX", area: 40, status: "OCCUPE" },
  });
  await db.tenant.create({
    data: {
      id: "tenant",
      societyId: "s",
      entityType: "PERSONNE_MORALE",
      companyName: "Fictif",
      email: "fictif@example.test",
    },
  });
  lease = (
    await db.lease.create({
      data: {
        societyId: "s",
        lotId: lot.id,
        tenantId: "tenant",
        leaseType: "COMMERCIAL_369",
        status: "EN_COURS",
        startDate: new Date("2020-01-01"),
        endDate: end,
        baseRentHT: 800,
        currentRentHT: 800,
        depositAmount: 1600,
      },
    })
  ).id;
  rev = (
    await db.rentRevision.create({
      data: {
        leaseId: lease,
        effectiveDate: end,
        previousRentHT: 800,
        newRentHT: 810,
        indexType: "ILC",
        baseIndexValue: 100,
        newIndexValue: 101.25,
      },
    })
  ).id;
}, 240000);
afterAll(async () => {
  await pg?.close();
});
it("refuse lecteur et extérieur", async () => {
  for (const id of ["reader", "other"]) expect((await assign(key(), id)).success).toBe(false);
});
it("filtre les destinataires et refuse un profil privé de tableau de bord", async () => {
  state.user = "alice";
  const rows = nodes(await page(undefined, "locatif"), WorkItemRow);
  expect(rows).toHaveLength(2);
  for (const row of rows)
    expect(row.members.map((m: { id: string }) => m.id).sort()).toEqual(["alice", "bob"]);
  expect(await assign(key(), "withoutDashboard")).toMatchObject({
    success: false,
    error: expect.stringContaining("tableau de bord"),
  });
  expect(await pg.prisma.workItemState.count()).toBe(0);
});
it("exclut un membre ou propriétaire désactivé et conserve l’affectation en cas de refus", async () => {
  const db = pg.prisma;
  for (const id of ["bob", "alice"]) {
    state.user = id === "bob" ? "alice" : "bob";
    await db.user.update({ where: { id }, data: { isActive: false } });
    try {
      const rows = nodes(await page(undefined, "locatif"), WorkItemRow);
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row.members.map((m: { id: string }) => m.id)).not.toContain(id);
      expect((await assign(key(), id)).success).toBe(false);
      expect(await db.workItemState.count()).toBe(0);
    } finally {
      await db.user.update({ where: { id }, data: { isActive: true } });
      state.user = "alice";
    }
  }
});
it("Alice délègue à Bob, Bob traite les deux tâches directement", async () => {
  const revisionKey = "rent_revision:" + rev;
  state.user = "bob";
  expect(
    (await setWorkItemState("s", { itemKey: key(), action: "ignore", reason: "test fictif" })).success,
  ).toBe(true);
  state.user = "alice";
  for (const k of [key(), revisionKey]) expect(await assign(k, "bob")).toMatchObject({ success: true });
  expect(nodes(await page(), WorkItemRow)).toHaveLength(0);
  expect(
    nodes(await page(undefined, "locatif"), WorkItemRow).filter(
      (p) => p.item.assignedToName === "bob" && !p.item.assignedToMe,
    ),
  ).toHaveLength(2);
  state.user = "bob";
  expect(await workQueueCounts("s", "alice")).toEqual({ count: 2, assigned: 0 });
  expect(await workQueueCounts("s", "bob")).toEqual({ count: 2, assigned: 2 });
  expect(await watchedAssignments("s", "bob")).toBe(2);
  const rows = nodes(await page(), WorkItemRow);
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.actionHref).toContain("volet=assignees");
    expect(row.item.assignedToMe).toBe(true);
    expect(row.actionHref).toContain(encodeURIComponent(row.item.itemKey));
    const execution = nodes(await page(row.item.itemKey), WorkExecution);
    expect(execution).toHaveLength(1);
    const panel = await WorkExecution(execution[0]);
    if (row.item.itemKey === key()) expect(panel?.props.children[1].props.leaseId).toBe(lease);
    else expect(panel?.props.revision.id).toBe(rev);
  }
  expect(await rejectRevision("s", rev, "Motif fictif de recette")).toMatchObject({ success: true });
  expect(await workQueueCounts("s", "bob")).toEqual({ count: 1, assigned: 1 });
  expect(await watchedAssignments("s", "bob")).toBe(1);
  expect(
    await renewLease("s", {
      leaseId: lease,
      newEndDate: "2035-03-20",
      expected: {
        tenantId: "tenant",
        endDate: end.toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" }),
      },
    }),
  ).toMatchObject({ success: true });
  expect(await workQueueCounts("s", "bob")).toEqual({ count: 0, assigned: 0 });
  expect(await watchedAssignments("s", "bob")).toBe(0);
  for (const user of ["bob", "alice"]) expect(await countOpenWorkItems("s", user)).toBe(0);
}, 60000);

it("ne tronque pas la veille au-delà du seuil et ignore les anciennes sources", async () => {
  const db = pg.prisma;
  const rows = Array.from({ length: 13 }, (_, i) => ({
    id: "dossier-" + i, societyId: "s", firstName: "Test", lastName: "Dossier",
  }));
  await db.candidate.createMany({ data: rows });
  await db.workItemState.createMany({ data: rows.map(row => ({
    societyId: "s", userId: "bob", status: "ASSIGNED", itemType: "candidate_active",
    itemKey: "candidate_active:" + row.id,
  })) });
  expect(await watchedAssignments("s", "bob")).toBe(13);
  expect(await watchedAssignments("s", "alice")).toBe(0);
  await db.candidate.deleteMany({ where: { societyId: "s", id: { in: rows.map(r => r.id) } } });
  expect(await watchedAssignments("s", "bob")).toBe(0);
}, 30_000);
