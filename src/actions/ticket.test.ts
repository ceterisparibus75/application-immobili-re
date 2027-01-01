import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("@/lib/workflow-engine", () => ({ triggerEventWorkflows: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/notifications-internal", () => ({
  createInternalNotification: vi.fn().mockResolvedValue({ id: "notif-1" }),
}));

import {
  addTicketMessageFromManager,
  getTicketById,
  getTickets,
  updateTicket,
} from "./ticket";
import * as ticketActions from "./ticket";
// Les fonctions du portail ne sont plus des Server Actions : elles vivent dans
// un module serveur pur, appelé seulement par /api/portal/** après résolution
// du locataire depuis la session portail.
import {
  addTicketMessageFromPortal,
  createTicketFromPortal,
  getPortalTicketById,
  getPortalTickets,
} from "@/lib/portal-tickets";
import { triggerEventWorkflows } from "@/lib/workflow-engine";
import { createAuditLog } from "@/lib/audit";
import { createInternalNotification } from "@/lib/notifications-internal";

const SOCIETY_ID = "society-1";
const TENANT_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const TICKET_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const MESSAGE_ID = "clh3x2z4k0002qh8g7z1y2v3v";
const MANAGER_ID = "user-manager-1";

const validCreateInput = {
  subject: "Fuite dans la cuisine",
  description: "Une fuite est apparue sous l'évier.",
  category: "PLOMBERIE" as const,
  priority: "HAUTE" as const,
  location: "Cuisine",
};

const validMessageInput = {
  ticketId: TICKET_ID,
  content: "Pouvez-vous intervenir rapidement ?",
};

const validUpdateInput = {
  id: TICKET_ID,
  status: "RESOLU" as const,
  priority: "URGENTE" as const,
  assignedToId: "clh3x2z4k0003qh8g7z1y2v3w",
};

const buildTenant = (overrides = {}) => ({
  id: TENANT_ID,
  societyId: SOCIETY_ID,
  entityType: "PERSONNE_PHYSIQUE",
  firstName: "Alice",
  lastName: "Durand",
  companyName: null,
  email: "alice@example.com",
  isActive: true,
  ...overrides,
});

const buildTicket = (overrides = {}) => ({
  id: TICKET_ID,
  societyId: SOCIETY_ID,
  tenantId: TENANT_ID,
  ticketNumber: "TK-2026-0001",
  subject: validCreateInput.subject,
  description: validCreateInput.description,
  category: validCreateInput.category,
  priority: validCreateInput.priority,
  status: "OUVERT",
  lotId: null,
  location: validCreateInput.location,
  assignedToId: null,
  tenant: buildTenant(),
  ...overrides,
});

describe("createTicketFromPortal", () => {
  beforeEach(() => {
    vi.mocked(createInternalNotification).mockClear();
    prismaMock.$queryRaw.mockResolvedValue([{ next: BigInt(1) }]);
    prismaMock.ticket.create.mockResolvedValue({ id: TICKET_ID } as never);
    prismaMock.ticketMessage.create.mockResolvedValue({ id: MESSAGE_ID } as never);
    prismaMock.userSociety.findMany.mockResolvedValue([
      { userId: MANAGER_ID },
      { userId: "user-manager-2" },
    ] as never);
  });

  it("retourne une erreur si le locataire est introuvable", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);

    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);

    expect(r.success).toBe(false);
    expect(r.error).toBe("Locataire introuvable");
  });

  it("réserve le prochain numéro global dans la transaction du premier message", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant() as never);
    prismaMock.$queryRaw.mockResolvedValue([{ next: BigInt(10001) }]);
    const result = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);
    expect(triggerEventWorkflows).toHaveBeenCalledWith("ticket.created", expect.objectContaining({
      societyId: SOCIETY_ID, entityId: TICKET_ID, entityData: { priority: "HAUTE", category: "PLOMBERIE" },
    }));
    expect(result.data?.ticketNumber).toMatch(/^TK-\d{4}-10001$/);
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    expect(prismaMock.$executeRaw).toHaveBeenCalledBefore(prismaMock.$queryRaw);
    expect(prismaMock.ticket.create).toHaveBeenCalledBefore(prismaMock.ticketMessage.create);
  });

  it("ne déclenche rien si le premier message échoue", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant() as never);
    prismaMock.ticketMessage.create.mockRejectedValueOnce(new Error("échec simulé"));
    const result = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);
    expect(result.success).toBe(false);
    expect(prismaMock.userSociety.findMany).not.toHaveBeenCalled();
  });

  it("crée un ticket, un premier message et notifie les gestionnaires", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant() as never);

    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);

    expect(r.success).toBe(true);
    expect(r.data).toEqual({ id: TICKET_ID, ticketNumber: `TK-${new Date().getFullYear()}-0001` });
    expect(prismaMock.ticket.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        societyId: SOCIETY_ID,
        tenantId: TENANT_ID,
        ticketNumber: `TK-${new Date().getFullYear()}-0001`,
      }),
    });
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ticketId: TICKET_ID,
        authorType: "TENANT",
        authorId: TENANT_ID,
        authorName: "Alice Durand",
      }),
    });
    expect(createInternalNotification).toHaveBeenCalledTimes(2);
  });

  it("utilise 'NORMALE' par défaut si priority absente → B2 arm1 L71", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant() as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inputWithoutPriority = { subject: "Test", description: "Desc", category: "PLOMBERIE" as const } as any;
    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, inputWithoutPriority);
    expect(r.success).toBe(true);
    expect(prismaMock.ticket.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ priority: "NORMALE" }) })
    );
  });
});

describe("addTicketMessageFromPortal", () => {
  beforeEach(() => {
    vi.mocked(createInternalNotification).mockClear();
    prismaMock.ticketMessage.create.mockResolvedValue({ id: MESSAGE_ID } as never);
  });

  it("retourne une erreur si le ticket est fermé", async () => {
    prismaMock.ticket.findFirst.mockResolvedValue(buildTicket({ status: "FERME" }) as never);

    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput);

    expect(r.success).toBe(false);
    expect(r.error).toBe("Ce ticket est ferme");
  });

  it("ne notifie pas un ancien membre", async () => {
    prismaMock.userSociety.findUnique.mockResolvedValue(null);
    prismaMock.ticket.findFirst.mockResolvedValue(buildTicket({ assignedToId: MANAGER_ID }) as never);
    expect((await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput)).success).toBe(true);
    expect(createInternalNotification).not.toHaveBeenCalled();
  });

  it("réouvre un ticket en attente et notifie le gestionnaire assigné", async () => {
    prismaMock.userSociety.findUnique.mockResolvedValue({ id: "membership" } as never);
    prismaMock.ticket.findFirst.mockResolvedValue(
      buildTicket({ status: "EN_ATTENTE", assignedToId: MANAGER_ID }) as never
    );
    prismaMock.ticket.update.mockResolvedValue({ id: TICKET_ID } as never);

    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput);

    expect(r.success).toBe(true);
    expect(r.data).toEqual({ id: MESSAGE_ID });
    expect(prismaMock.ticket.update).toHaveBeenCalledWith({
      where: { id: TICKET_ID },
      data: { status: "EN_COURS", resolvedAt: null, resolvedBy: null },
    });
    expect(createInternalNotification).toHaveBeenCalledWith({
      societyId: SOCIETY_ID,
      userId: MANAGER_ID,
      type: "TICKET_REPLY",
      title: "Reponse sur TK-2026-0001",
      message: 'Alice Durand a repondu au ticket "Fuite dans la cuisine"',
      link: `/tickets/${TICKET_ID}`,
    });
  });
});

describe("addTicketMessageFromManager", () => {
  beforeEach(() => {
    prismaMock.ticketMessage.create.mockResolvedValue({ id: MESSAGE_ID } as never);
    prismaMock.user.findUnique.mockResolvedValue({
      name: "Gestionnaire Test",
      email: "gestionnaire@example.com",
    } as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();

    const r = await addTicketMessageFromManager(SOCIETY_ID, validMessageInput);

    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("ajoute un message et assigne le ticket s'il était ouvert", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.ticket.findFirst.mockResolvedValue(buildTicket({ status: "OUVERT" }) as never);
    prismaMock.ticket.update.mockResolvedValue({ id: TICKET_ID } as never);

    const r = await addTicketMessageFromManager(SOCIETY_ID, validMessageInput);

    expect(r.success).toBe(true);
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith({
      data: {
        ticketId: TICKET_ID,
        authorType: "MANAGER",
        authorId: "user-1",
        authorName: "Gestionnaire Test",
        content: validMessageInput.content,
      },
    });
    expect(prismaMock.ticket.update).toHaveBeenCalledWith({
      where: { id: TICKET_ID },
      data: { status: "EN_COURS", assignedToId: "user-1" },
    });
  });
});

describe("updateTicket", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated();

    const r = await updateTicket(SOCIETY_ID, validUpdateInput);

    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("refuse un destinataire extérieur à la société", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.ticket.findFirst.mockResolvedValue(buildTicket() as never);
    prismaMock.userSociety.findUnique.mockImplementation((async ({ where }: { where: { userId_societyId: { userId: string } } }) =>
      where.userId_societyId.userId === validUpdateInput.assignedToId ? null : { role: "GESTIONNAIRE" }) as never);
    expect((await updateTicket(SOCIETY_ID, validUpdateInput)).error).toBe("Destinataire introuvable");
    expect(prismaMock.userSociety.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId_societyId: { userId: validUpdateInput.assignedToId, societyId: SOCIETY_ID } },
    }));
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });

  it("met à jour un ticket, ajoute resolvedAt/resolvedBy et écrit l'audit", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.ticket.findFirst.mockResolvedValue(buildTicket() as never);
    prismaMock.ticket.update.mockResolvedValue({ id: TICKET_ID } as never);

    const r = await updateTicket(SOCIETY_ID, validUpdateInput);

    expect(r.success).toBe(true);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith({
      where: { id: TICKET_ID },
      data: expect.objectContaining({
        status: "RESOLU",
        priority: "URGENTE",
        assignedToId: "clh3x2z4k0003qh8g7z1y2v3w",
        resolvedBy: "user-1",
      }),
    });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        societyId: SOCIETY_ID,
        userId: "user-1",
        action: "UPDATE",
        entity: "Ticket",
        entityId: TICKET_ID,
      })
    );
  });
});

describe("ticket queries", () => {
  it("getTickets retourne [] si non authentifié", async () => {
    mockUnauthenticated();

    const r = await getTickets(SOCIETY_ID);

    expect(r).toEqual([]);
  });

  it("getTickets retourne les tickets de la société", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.ticket.findMany.mockResolvedValue([{ id: TICKET_ID }] as never);

    const r = await getTickets(SOCIETY_ID);

    expect(r).toEqual([{ id: TICKET_ID }]);
    expect(prismaMock.ticket.findMany.mock.calls[0][0]?.include?.messages).toEqual({
      take: 2, select: { authorType: true, createdAt: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    expect(prismaMock.ticket.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societyId: SOCIETY_ID } })
    );
  });

  it("getTicketById retourne null si non authentifié", async () => {
    mockUnauthenticated();

    const r = await getTicketById(SOCIETY_ID, TICKET_ID);

    expect(r).toBeNull();
  });

  it("getPortalTickets retourne les tickets du locataire", async () => {
    prismaMock.ticket.findMany.mockResolvedValue([{ id: TICKET_ID }] as never);

    const r = await getPortalTickets(TENANT_ID);

    expect(r).toEqual([{ id: TICKET_ID }]);
    expect(prismaMock.ticket.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: TENANT_ID } })
    );
  });

  it("getPortalTicketById retourne le ticket du portail avec ses messages", async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ id: TICKET_ID, messages: [] } as never);

    const r = await getPortalTicketById(TENANT_ID, TICKET_ID);

    expect(r).toEqual({ id: TICKET_ID, messages: [] });
    expect(prismaMock.ticket.findFirst).toHaveBeenCalledWith({
      where: { id: TICKET_ID, tenantId: TENANT_ID },
      include: {
        messages: {
          orderBy: { createdAt: "asc" },
        },
      },
    });
  });
});


// ─── createTicketFromPortal — branches manquantes ─────────────────────────────

describe("createTicketFromPortal — branches manquantes", () => {
  beforeEach(() => {
    vi.mocked(createInternalNotification).mockClear();
    prismaMock.$queryRaw.mockResolvedValue([{ next: BigInt(1) }]);
    prismaMock.ticket.create.mockResolvedValue({ id: TICKET_ID } as never);
    prismaMock.ticketMessage.create.mockResolvedValue({ id: MESSAGE_ID } as never);
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
  });

  it("retourne une erreur Zod si input invalide (ligne 50)", async () => {
    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, { subject: "", description: "", category: "PLOMBERIE" as const, priority: "NORMALE" as const });
    expect(r.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue (lignes 112-113)", async () => {
    prismaMock.tenant.findFirst.mockRejectedValue(new Error("DB error"));
    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Erreur");
  });

  it("PERSONNE_MORALE avec companyName → authorName depuis companyName (lignes 78 TRUE, 79 left)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant({ entityType: "PERSONNE_MORALE", companyName: "SCI Test" }) as never);
    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: "SCI Test" }) })
    );
  });

  it("PERSONNE_MORALE companyName null, email present → fallback email (ligne 79 middle)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant({ entityType: "PERSONNE_MORALE", companyName: null, email: "sci@example.com" }) as never);
    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: "sci@example.com" }) })
    );
  });

  it("PERSONNE_MORALE sans nom ni email + sans priority/location → 'Locataire' + fallbacks (lignes 71/73 right, 79 right)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant({ entityType: "PERSONNE_MORALE", companyName: null, email: null }) as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, { subject: "Test", description: "Desc", category: "PLOMBERIE" as const } as any);
    expect(r.success).toBe(true);
    expect(prismaMock.ticket.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ priority: "NORMALE", location: null }) })
    );
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: "Locataire" }) })
    );
  });

  it("PERSONNE_PHYSIQUE noms null, email present → trim vide → email (ligne 80 binary counts[1])", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant({ firstName: null, lastName: null, email: "alice@example.com" }) as never);
    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: "alice@example.com" }) })
    );
  });

  it("PERSONNE_PHYSIQUE noms null, email null → 'Locataire' (ligne 80 binary counts[2], email ?? right)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant({ firstName: null, lastName: null, email: null }) as never);
    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: "Locataire" }) })
    );
  });
});

// ─── addTicketMessageFromPortal — branches manquantes ─────────────────────────

describe("addTicketMessageFromPortal — branches manquantes", () => {
  beforeEach(() => {
    prismaMock.ticketMessage.create.mockResolvedValue({ id: MESSAGE_ID } as never);
    prismaMock.ticket.update.mockResolvedValue({} as never);
  });

  it("retourne une erreur Zod si input invalide (ligne 126)", async () => {
    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, { ticketId: "", content: "" });
    expect(r.success).toBe(false);
  });

  it("retourne une erreur si le ticket est introuvable (ligne 133)", async () => {
    prismaMock.ticket.findFirst.mockResolvedValue(null);
    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(false);
    expect(r.error).toContain("introuvable");
  });

  it("retourne une erreur generique si la BDD echoue (lignes 173-174)", async () => {
    prismaMock.ticket.findFirst.mockRejectedValue(new Error("DB error"));
    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Erreur");
  });

  it("PERSONNE_MORALE tenant avec companyName → authorName companyName (lignes 136 TRUE, 137 left)", async () => {
    prismaMock.ticket.findFirst.mockResolvedValue(
      buildTicket({ status: "EN_COURS", tenant: buildTenant({ entityType: "PERSONNE_MORALE", companyName: "SCI Lyon" }), assignedToId: null }) as never
    );
    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: "SCI Lyon" }) })
    );
  });

  it("PERSONNE_MORALE tenant companyName null → 'Locataire' (ligne 137 right)", async () => {
    prismaMock.ticket.findFirst.mockResolvedValue(
      buildTicket({ status: "EN_COURS", tenant: buildTenant({ entityType: "PERSONNE_MORALE", companyName: null }), assignedToId: null }) as never
    );
    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: "Locataire" }) })
    );
  });

  it("PERSONNE_PHYSIQUE noms null → trim vide → 'Locataire' (ligne 138 right branches)", async () => {
    prismaMock.ticket.findFirst.mockResolvedValue(
      buildTicket({ status: "EN_COURS", tenant: buildTenant({ firstName: null, lastName: null }), assignedToId: null }) as never
    );
    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: "Locataire" }) })
    );
  });

  it("status RESOLU → réouvre + || RESOLU right branch (ligne 151 binary right)", async () => {
    prismaMock.ticket.findFirst.mockResolvedValue(
      buildTicket({ status: "RESOLU", assignedToId: MANAGER_ID }) as never
    );
    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith({
      where: { id: TICKET_ID },
      data: { status: "EN_COURS", resolvedAt: null, resolvedBy: null },
    });
  });

  it("status OUVERT, sans assignedToId → IF 151 FALSE + IF 159 FALSE (pas de notif)", async () => {
    prismaMock.ticket.findFirst.mockResolvedValue(
      buildTicket({ status: "OUVERT", assignedToId: null }) as never
    );
    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });
});

// ─── addTicketMessageFromManager — branches manquantes ────────────────────────

describe("addTicketMessageFromManager — branches manquantes", () => {
  beforeEach(() => {
    prismaMock.ticketMessage.create.mockResolvedValue({ id: MESSAGE_ID } as never);
    prismaMock.ticket.update.mockResolvedValue({} as never);
  });

  it("retourne une erreur Zod si input invalide (ligne 189)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const r = await addTicketMessageFromManager(SOCIETY_ID, { ticketId: "", content: "" });
    expect(r.success).toBe(false);
  });

  it("retourne une erreur si le ticket est introuvable (ligne 195)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.ticket.findFirst.mockResolvedValue(null);
    const r = await addTicketMessageFromManager(SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(false);
    expect(r.error).toContain("introuvable");
  });

  it("retourne une erreur ForbiddenError (ligne 225)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const r = await addTicketMessageFromManager(SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue (lignes 226-227)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.ticket.findFirst.mockRejectedValue(new Error("DB error"));
    const r = await addTicketMessageFromManager(SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Erreur");
  });

  it("user.name null → fallback email (ligne 207 middle branch)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.ticket.findFirst.mockResolvedValue(buildTicket({ status: "EN_COURS" }) as never);
    prismaMock.user.findUnique.mockResolvedValue({ name: null, email: "gestionnaire@example.com" } as never);
    const r = await addTicketMessageFromManager(SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: "gestionnaire@example.com" }) })
    );
  });

  it("user null → 'Gestionnaire' (ligne 207 right branch)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.ticket.findFirst.mockResolvedValue(buildTicket({ status: "EN_COURS" }) as never);
    prismaMock.user.findUnique.mockResolvedValue(null as never);
    const r = await addTicketMessageFromManager(SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticketMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorName: "Gestionnaire" }) })
    );
  });

  it("ticket status EN_COURS → pas de update (ligne 213 IF FALSE)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.ticket.findFirst.mockResolvedValue(buildTicket({ status: "EN_COURS" }) as never);
    prismaMock.user.findUnique.mockResolvedValue({ name: "Gestionnaire Test", email: "g@example.com" } as never);
    const r = await addTicketMessageFromManager(SOCIETY_ID, validMessageInput);
    expect(r.success).toBe(true);
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
  });
});

// ─── updateTicket — branches manquantes ───────────────────────────────────────

describe("updateTicket — branches manquantes", () => {
  it("retourne une erreur Zod si input invalide (ligne 240)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const r = await updateTicket(SOCIETY_ID, { id: "" });
    expect(r.success).toBe(false);
  });

  it("retourne une erreur si le ticket est introuvable (ligne 248)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.ticket.findFirst.mockResolvedValue(null);
    const r = await updateTicket(SOCIETY_ID, validUpdateInput);
    expect(r.success).toBe(false);
    expect(r.error).toContain("introuvable");
  });

  it("met a jour le closedAt/closedBy si statut FERME (lignes 258-259)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.ticket.findFirst.mockResolvedValue({ id: TICKET_ID, status: "EN_COURS" } as never);
    prismaMock.ticket.update.mockResolvedValue({} as never);
    const r = await updateTicket(SOCIETY_ID, { id: TICKET_ID, status: "FERME" as const });
    expect(r.success).toBe(true);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ closedAt: expect.any(Date) }) })
    );
  });

  it("retourne une erreur ForbiddenError (ligne 281)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const r = await updateTicket(SOCIETY_ID, validUpdateInput);
    expect(r.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue (lignes 282-283)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.ticket.findFirst.mockRejectedValue(new Error("DB error"));
    const r = await updateTicket(SOCIETY_ID, validUpdateInput);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Erreur");
  });

  it("updateTicket sans status → IF 251 FALSE (only priority updated)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE);
    prismaMock.ticket.findFirst.mockResolvedValue(buildTicket({ status: "EN_COURS" }) as never);
    prismaMock.ticket.update.mockResolvedValue({} as never);
    const r = await updateTicket(SOCIETY_ID, { id: TICKET_ID, priority: "HAUTE" as const });
    expect(r.success).toBe(true);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ priority: "HAUTE" }) })
    );
    const callData = prismaMock.ticket.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(callData.status).toBeUndefined();
    expect(callData.resolvedAt).toBeUndefined();
  });
});


// ─── getTicketById — retourne le ticket (ligne 314) ──────────────────────────

describe("getTicketById — succes", () => {
  it("retourne le ticket si authentifie (ligne 314)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.ticket.findFirst.mockResolvedValue({ id: TICKET_ID, status: "OUVERT", messages: [] } as never);

    const r = await getTicketById(SOCIETY_ID, TICKET_ID);

    expect(r).not.toBeNull();
    expect(r?.id).toBe(TICKET_ID);
  });
});



// ─── Cloisonnement du portail ─────────────────────────────────────────────────

describe("tickets du portail — exposition et cloisonnement", () => {
  it("les fonctions du portail ne sont plus exportées par le fichier \"use server\"", () => {
    const exported = Object.keys(ticketActions);
    expect(exported).not.toContain("createTicketFromPortal");
    expect(exported).not.toContain("addTicketMessageFromPortal");
    expect(exported).not.toContain("getPortalTickets");
    expect(exported).not.toContain("getPortalTicketById");
  });

  it("refuse un lot qui n'est pas loué par le locataire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant() as never);
    prismaMock.lease.count.mockResolvedValue(0 as never);

    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, {
      ...validCreateInput,
      lotId: "clh3x2z4k0009qh8g7z1y2v9z",
    });

    expect(r).toEqual({ success: false, error: "Lot introuvable" });
    expect(prismaMock.lease.count).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        societyId: SOCIETY_ID,
        deletedAt: null,
        OR: [
          { lotId: "clh3x2z4k0009qh8g7z1y2v9z" },
          { leaseLots: { some: { lotId: "clh3x2z4k0009qh8g7z1y2v9z" } } },
        ],
      },
    });
    expect(prismaMock.ticket.create).not.toHaveBeenCalled();
  });

  it("accepte un lot loué par le locataire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant() as never);
    prismaMock.lease.count.mockResolvedValue(1 as never);
    vi.mocked(createInternalNotification).mockClear();
    prismaMock.$queryRaw.mockResolvedValue([{ next: BigInt(1) }]);
    prismaMock.ticket.create.mockResolvedValue({ id: TICKET_ID } as never);
    prismaMock.ticketMessage.create.mockResolvedValue({ id: MESSAGE_ID } as never);
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);

    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, {
      ...validCreateInput,
      lotId: "clh3x2z4k0009qh8g7z1y2v9z",
    });

    expect(r.success).toBe(true);
    expect(prismaMock.ticket.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ lotId: "clh3x2z4k0009qh8g7z1y2v9z" }) })
    );
  });

  it("getPortalTickets restreint à la société quand elle est fournie", async () => {
    prismaMock.ticket.findMany.mockResolvedValue([] as never);
    await getPortalTickets(TENANT_ID, SOCIETY_ID);
    expect(prismaMock.ticket.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: TENANT_ID, societyId: SOCIETY_ID } })
    );
  });
});

// ─── Contre-audit A144 à A146 : justificatifs individuels ─────────────────────

describe("tickets — justificatifs A144 à A146", () => {
  const sqlOf = (call: unknown[]) => (call[0] as readonly string[]).join("?");

  beforeEach(() => {
    vi.mocked(triggerEventWorkflows).mockClear();
    vi.mocked(createInternalNotification).mockClear();
    prismaMock.tenant.findFirst.mockResolvedValue(buildTenant() as never);
    prismaMock.ticket.create.mockResolvedValue({ id: TICKET_ID } as never);
    prismaMock.ticketMessage.create.mockResolvedValue({ id: MESSAGE_ID } as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: MANAGER_ID }] as never);
  });

  it("A144 — numérotation globale : la 1re demande de la société B suit le dernier numéro de la société A, sous verrou annuel", async () => {
    const year = new Date().getUTCFullYear();
    // La société A a déjà TK-<année>-0001 : le maximum est lu toutes sociétés confondues.
    prismaMock.$queryRaw.mockResolvedValue([{ next: BigInt(2) }]);
    const r = await createTicketFromPortal(TENANT_ID, "society-B", validCreateInput);

    expect(r.success).toBe(true);
    expect(r.data?.ticketNumber).toBe(`TK-${year}-0002`);
    const lock = sqlOf(prismaMock.$executeRaw.mock.calls[0] as unknown[]);
    expect(lock).toContain("pg_advisory_xact_lock");
    expect(prismaMock.$executeRaw.mock.calls[0]).toContain(year);
    const select = sqlOf(prismaMock.$queryRaw.mock.calls[0] as unknown[]);
    expect(select).toContain('MAX(substring("ticketNumber"');
    expect(select).not.toContain("societyId");
    expect(prismaMock.$executeRaw).toHaveBeenCalledBefore(prismaMock.$queryRaw);
  });

  it("A145 — échec du premier message : la création est annulée avec la transaction et l'échec est signalé, sans notification", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ next: BigInt(1) }]);
    prismaMock.ticketMessage.create.mockRejectedValueOnce(new Error("échec simulé"));
    const r = await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);

    expect(r).toEqual({ success: false, error: "Erreur lors de la creation du ticket" });
    // Ticket et message sont écrits par le même client transactionnel : l'erreur
    // remonte de `$transaction`, PostgreSQL annule la création du ticket.
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    expect(prismaMock.ticket.create).toHaveBeenCalledBefore(prismaMock.ticketMessage.create);
    await expect(prismaMock.$transaction.mock.results[0].value).rejects.toThrow("échec simulé");
    expect(triggerEventWorkflows).not.toHaveBeenCalled();
    expect(createInternalNotification).not.toHaveBeenCalled();
  });

  it("A148 — événement métier : la création d'un ticket par le locataire déclenche les automatisations « ticket.created » après validation", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ next: BigInt(1) }]);
    await createTicketFromPortal(TENANT_ID, SOCIETY_ID, validCreateInput);
    expect(triggerEventWorkflows).toHaveBeenCalledWith("ticket.created", {
      societyId: SOCIETY_ID, entityType: "Ticket", entityId: TICKET_ID,
      entityData: { priority: "HAUTE", category: "PLOMBERIE" },
    });
    expect(prismaMock.$transaction).toHaveBeenCalledBefore(vi.mocked(triggerEventWorkflows));
  });

  it("A146 — réouverture d'un ticket résolu par le gestionnaire : date et auteur de la résolution effacés", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.ticket.findFirst.mockResolvedValue(
      buildTicket({ status: "RESOLU", resolvedAt: new Date("2026-03-01"), resolvedBy: MANAGER_ID }) as never,
    );
    prismaMock.ticket.update.mockResolvedValue({} as never);
    const r = await updateTicket(SOCIETY_ID, { id: TICKET_ID, status: "EN_COURS" });

    expect(r.success).toBe(true);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith({
      where: { id: TICKET_ID },
      data: { status: "EN_COURS", resolvedAt: null, resolvedBy: null, closedAt: null, closedBy: null },
    });
  });

  it("A146 — réponse du locataire sur un ticket résolu : réouverture sans date ni auteur de résolution", async () => {
    prismaMock.ticket.findFirst.mockResolvedValue(
      buildTicket({ status: "RESOLU", resolvedAt: new Date("2026-03-01"), resolvedBy: MANAGER_ID }) as never,
    );
    const r = await addTicketMessageFromPortal(TENANT_ID, SOCIETY_ID, validMessageInput);

    expect(r.success).toBe(true);
    expect(prismaMock.ticket.update).toHaveBeenCalledWith({
      where: { id: TICKET_ID },
      data: { status: "EN_COURS", resolvedAt: null, resolvedBy: null },
    });
  });

  it("A146 — un ticket déjà résolu et re-marqué résolu garde sa date de résolution d'origine", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.ticket.findFirst.mockResolvedValue(buildTicket({ status: "RESOLU" }) as never);
    prismaMock.ticket.update.mockResolvedValue({} as never);
    await updateTicket(SOCIETY_ID, { id: TICKET_ID, status: "RESOLU" });
    const data = prismaMock.ticket.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).not.toHaveProperty("resolvedAt");
    expect(data).not.toHaveProperty("resolvedBy");
  });
});
