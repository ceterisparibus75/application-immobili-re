/// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { addTicketMessageFromManager, getTicketById, getTickets, updateTicket } from "@/actions/ticket";
import {
  addTicketMessageFromPortal, createTicketFromPortal, getPortalTicketById, getPortalTickets,
} from "@/lib/portal-tickets";
import { TICKET_CATEGORIES, TICKET_PRIORITIES } from "@/validations/ticket";

const state = vi.hoisted(() => ({
  prisma: null as unknown, agent: "", notify: vi.fn(), workflow: vi.fn(), email: vi.fn(), quota: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.prisma; } }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: state.agent } }) }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendTicketReplyToTenantEmail: state.email }));
vi.mock("@/lib/email-quota", () => ({ consumeEmailQuota: state.quota }));
vi.mock("@/lib/notifications-internal", () => ({ createInternalNotification: state.notify }));
vi.mock("@/lib/workflow-engine", () => ({ triggerEventWorkflows: state.workflow }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let pg: PgliteDatabase;
const firms = ["Aube", "Dune"] as const;
type Firm = typeof firms[number];
const people = {} as Record<Firm, { agent: string; tenant: string; email: string }>;
const subject = "Demande pour le lot 01";
const description = "Merci de me rappeler au sujet du lot 01.";
beforeAll(async () => {
  pg = await createPgliteDatabase();
  state.prisma = pg.prisma;
  await pg.db.exec("SET session_replication_role = origin");
  const db = pg.prisma;
  for (const societyId of firms) {
    await db.society.create({ data: {
      id: societyId, name: "SCI " + societyId, addressLine1: "2 rue Exemple", city: "Lyon", postalCode: "69001",
      legalForm: "SCI", taxRegime: "IS", vatRegime: "TVA",
    } });
    const { id: agent } = await db.user.create({ data: {
      name: "Gestion " + societyId, email: "agent-" + societyId + "@example.test", passwordHash: "fixture",
    } });
    await db.userSociety.create({ data: {
      societyId, userId: agent, role: "GESTIONNAIRE", modulePermissions: { patrimoine: ["read", "write"] },
    } });
    const email = "lou-" + societyId + "@example.test";
    const { id: tenant } = await db.tenant.create({ data: {
      societyId, email, entityType: "PERSONNE_PHYSIQUE", firstName: "Lou", lastName: "Martin",
    } });
    people[societyId] = { tenant, agent, email };
  }
}, 240_000);
afterAll(async () => { await pg?.close(); });
beforeEach(() => {
  vi.clearAllMocks();
  state.email.mockResolvedValue(undefined);
  state.quota.mockResolvedValue(null);
});

async function openTicket(firm: Firm, category: typeof TICKET_CATEGORIES[number] = "MAINTENANCE") {
  const result = await createTicketFromPortal(people[firm].tenant, firm, {
    subject, description, category, priority: "NORMALE", location: "Bureau",
  });
  expect(result).toMatchObject({ success: true });
  return result.data!;
}

describe.each(firms)("Demandes locatives de %s", firm => {
  const other = firm === "Aube" ? "Dune" : "Aube";
  beforeEach(() => { state.agent = people[firm].agent; });

  it.each(TICKET_CATEGORIES)("enregistre une demande %s et notifie le gestionnaire local", async category => {
    const { tenant, agent } = people[firm];
    const { id, ticketNumber } = await openTicket(firm, category);
    expect(ticketNumber).toMatch(/^TK-\d{4}-\d{4,}$/);
    expect(state.notify).toHaveBeenCalledTimes(1);
    expect(state.notify).toHaveBeenCalledWith(expect.objectContaining({
      societyId: firm, userId: agent, type: "TICKET_CREATED", link: "/tickets/" + id,
    }));
    expect(state.workflow).toHaveBeenCalledWith("ticket.created", {
      societyId: firm, entityType: "Ticket", entityId: id, entityData: { category, priority: "NORMALE" },
    });
    const detail = await getPortalTicketById(tenant, id, firm);
    expect(detail).toMatchObject({
      subject, category, status: "OUVERT", location: "Bureau",
      messages: [{ authorType: "TENANT", authorId: tenant, authorName: "Lou Martin", content: description }],
    });
    expect((await getTicketById(firm, id))?.messages).toEqual(detail!.messages);
  });

  it.each(TICKET_PRIORITIES)("affecte puis désaffecte une demande de priorité %s", async priority => {
    const { id } = await openTicket(firm);
    const assignedToId = people[firm].agent;
    expect(await updateTicket(firm, { id, priority, assignedToId })).toMatchObject({ success: true });
    expect(await getTicketById(firm, id)).toMatchObject({ priority, assignedToId });
    expect(await updateTicket(firm, { id, assignedToId: null })).toMatchObject({ success: true });
    expect(await getTicketById(firm, id)).toMatchObject({ priority, assignedToId: null });
  });

  it.each(["EN_ATTENTE", "RESOLU"] as const)("reprend la discussion après le statut %s", async status => {
    const { tenant, agent, email } = people[firm];
    const { id, ticketNumber } = await openTicket(firm);
    const response = { ticketId: id, content: "Visite proposée jeudi." };
    expect(await addTicketMessageFromManager(firm, response)).toMatchObject({ success: true });
    expect(await getTicketById(firm, id)).toMatchObject({ status: "EN_COURS", assignedToId: agent });
    expect(state.email).toHaveBeenCalledTimes(1);
    expect(state.email).toHaveBeenCalledWith(expect.objectContaining({
      to: email, ticketNumber, ticketId: id, tenantName: "Lou Martin", managerName: "Gestion " + firm,
    }));
    expect(await updateTicket(firm, { id, status })).toMatchObject({ success: true });
    if (status === "RESOLU") expect(await getTicketById(firm, id)).toMatchObject({
      resolvedAt: expect.any(Date), resolvedBy: agent,
    });
    const reply = { ticketId: id, content: "Je suis disponible jeudi." };
    expect(await addTicketMessageFromPortal(tenant, firm, reply)).toMatchObject({ success: true });
    expect(state.notify).toHaveBeenLastCalledWith(expect.objectContaining({
      societyId: firm, userId: agent, type: "TICKET_REPLY", link: "/tickets/" + id,
    }));
    const current = await getPortalTicketById(tenant, id, firm);
    expect(current).toMatchObject({ status: "EN_COURS", resolvedAt: null, resolvedBy: null });
    expect(current!.messages.map(message => message.content)).toEqual([description, response.content, reply.content]);
  });

  it("conserve l’historique à la clôture puis permet la réouverture", async () => {
    const { id } = await openTicket(firm);
    const { agent, tenant } = people[firm];
    expect(await updateTicket(firm, { id, status: "FERME" })).toMatchObject({ success: true });
    const reply = { ticketId: id, content: "Demande de précision" };
    expect(await addTicketMessageFromPortal(tenant, firm, reply)).toMatchObject({ success: false, error: "Ce ticket est ferme" });
    expect(await getTicketById(firm, id)).toMatchObject({
      closedAt: expect.any(Date), closedBy: agent, messages: [{ content: description }],
    });
    expect(await updateTicket(firm, { id, status: "OUVERT" })).toMatchObject({ success: true });
    expect(await addTicketMessageFromPortal(tenant, firm, reply)).toMatchObject({ success: true });
    expect(await getTicketById(firm, id)).toMatchObject({
      closedAt: null, closedBy: null, messages: [{ content: description }, { content: reply.content }],
    });
  });

  it("conserve la réponse quand le quota de courriels est atteint", async () => {
    const { id } = await openTicket(firm);
    state.quota.mockResolvedValueOnce("Quota atteint");
    expect(await addTicketMessageFromManager(firm, { ticketId: id, content: "Bien reçu" })).toMatchObject({ success: true });
    expect(state.quota).toHaveBeenCalledWith(firm);
    expect(state.email).not.toHaveBeenCalled();
    expect((await getTicketById(firm, id))?.messages).toHaveLength(2);
  });

  it("rapproche les listes du portail et du gestionnaire après deux demandes homonymes", async () => {
    const local = await openTicket(firm);
    const distant = await openTicket(other);
    expect(local.ticketNumber).not.toBe(distant.ticketNumber);
    expect(await updateTicket(firm, { id: local.id, priority: "URGENTE" })).toMatchObject({ success: true });
    const manager = await getTickets(firm);
    const portal = await getPortalTickets(people[firm].tenant, firm);
    expect(manager.map(row => row.id).sort()).toEqual(portal.map(row => row.id).sort());
    expect(manager.every(row => row.societyId === firm && row.tenantId === people[firm].tenant)).toBe(true);
    expect(manager.find(row => row.id === local.id)).toMatchObject({ priority: "URGENTE", _count: { messages: 1 } });
    expect(await getPortalTicketById(people[other].tenant, distant.id, other))
      .toMatchObject({ priority: "NORMALE", status: "OUVERT", messages: [{ content: description }] });
  });
});
