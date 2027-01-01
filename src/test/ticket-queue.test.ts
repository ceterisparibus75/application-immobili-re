// @vitest-environment node
import { beforeAll, afterAll, vi, it, expect } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { assignWorkItem, setWorkItemState } from "@/actions/work-items";
import { watchedAssignments, workQueueCounts, countOpenWorkItems } from "@/lib/work-queue";
import { fetchWorkItems, proveWorkItemInSociety } from "@/lib/work-queue";
import { addTicketMessageFromPortal } from "@/lib/portal-tickets";
vi.mock("@/lib/workflow-engine", () => ({ triggerEventWorkflows: vi.fn() }));
vi.mock("@/lib/notifications-internal", () => ({ createInternalNotification: vi.fn() }));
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
let pg: PgliteDatabase;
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
  await db.tenant.create({
    data: {
      id: "tenant",
      societyId: "s",
      entityType: "PERSONNE_MORALE",
      companyName: "Fictif",
      email: "fictif@example.test",
    },
  });
}, 240000);
afterAll(async () => {
  await pg?.close();
});
async function createTicket(status: "OUVERT" | "EN_ATTENTE" | "RESOLU" | "FERME" | "EN_COURS") {
  return pg.prisma.ticket.create({ data: {
    societyId: "s", tenantId: "tenant", subject: "Fuite fictive", description: "Essai",
    category: "MAINTENANCE", priority: "URGENTE", status, ticketNumber: "TEST-" + status,
  } });
}
const reply = (ticketId: string, societyId = "s") =>
  addTicketMessageFromPortal("tenant", societyId, { ticketId, content: "Retour fictif" });

it("relance la tâche personnelle sans perdre son affectation ni masquer un message récent", async () => {
  const { id } = await createTicket("EN_COURS");
  const itemKey = "ticket_open:" + id;
  expect(await countOpenWorkItems("s", "bob")).toBe(0);
  expect((await reply(id, "ailleurs")).success).toBe(false);
  expect((await reply(id)).success).toBe(true);
  const [first] = await fetchWorkItems("s", "bob");
  expect(first).toMatchObject({ itemKey, urgency: "urgent", href: "/tickets/" + id });
  expect(first.subtitle).toContain("Réponse à vérifier");
  expect(await proveWorkItemInSociety("ailleurs", itemKey)).toBeNull();
  expect(await countOpenWorkItems("s", "withoutDashboard")).toBe(0);
  expect(await assignWorkItem("s", { itemKey, assigneeId: "bob", expectedAssignmentId: null }))
    .toMatchObject({ success: true });
  state.user = "bob";
  const mark = (ticketRevision?: string, action = "done") =>
    setWorkItemState("s", { itemKey, ticketRevision, action, reason: "Essai" });
  expect((await mark()).success).toBe(false);
  expect((await mark(first.ticketRevision)).success).toBe(true);
  expect(await watchedAssignments("s", "bob")).toBe(0);
  expect(await countOpenWorkItems("s", "alice")).toBe(1);
  expect((await reply(id)).success).toBe(true);
  expect(await workQueueCounts("s", "bob")).toEqual({ count: 1, assigned: 1 });
  expect(await watchedAssignments("s", "bob")).toBe(1);
  expect((await mark(first.ticketRevision, "ignore")).success).toBe(false);
  const [next] = await fetchWorkItems("s", "bob");
  expect(next.personalStatus).toBeNull();
  expect((await mark(next.ticketRevision, "ignore")).success).toBe(true);
  expect(await countOpenWorkItems("s", "bob")).toBe(0);
  expect((await reply(id)).success).toBe(true);
  expect(await workQueueCounts("s", "bob")).toEqual({ count: 1, assigned: 1 });
  const manager = await pg.prisma.ticketMessage.create({ data: {
    ticketId: id, authorType: "MANAGER", authorId: "bob", authorName: "Bob", content: "Essai",
  } });
  expect(await watchedAssignments("s", "bob")).toBe(0);
  expect(await proveWorkItemInSociety("s", itemKey)).toBeNull();
  expect(await countOpenWorkItems("s", "bob")).toBe(0);
  await pg.prisma.ticketMessage.create({ data: {
    ticketId: id, authorType: "TENANT", authorId: "tenant", authorName: "Test", content: "Essai",
    createdAt: manager.createdAt,
  } });
  expect((await fetchWorkItems("s", "bob"))[0].subtitle).toContain("Échanges simultanés");
}, 30000);

it.each(["EN_ATTENTE", "RESOLU", "OUVERT", "FERME"] as const)("réponse depuis %s", async status => {
  const { id } = await createTicket(status);
  const check = () => proveWorkItemInSociety("s", "ticket_open:" + id);
  expect(Boolean(await check())).toBe(["OUVERT", "EN_ATTENTE"].includes(status));
  expect((await reply(id)).success).toBe(status !== "FERME");
  expect(Boolean(await check())).toBe(status !== "FERME");
  const ticket = await pg.prisma.ticket.findUniqueOrThrow({ where: { id } });
  expect(ticket.status).toBe(["EN_ATTENTE", "RESOLU"].includes(status) ? "EN_COURS" : status);
});
