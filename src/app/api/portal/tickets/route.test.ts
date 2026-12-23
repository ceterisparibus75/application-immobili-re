// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { getPortalSession } = vi.hoisted(() => ({ getPortalSession: vi.fn() }));
vi.mock("@/lib/portal-auth", () => ({ getPortalSession }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/notifications-internal", () => ({ createInternalNotification: vi.fn() }));

import { GET as listTickets, POST as createTicket } from "./route";
import { GET as getTicket } from "./[id]/route";
import { POST as postMessage } from "./[id]/messages/route";

const TENANT_ROW = { id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] };
const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe("API tickets du portail — cloisonnement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPortalSession.mockResolvedValue({ tenantId: "tenant-1", societyId: "society-1", email: "tenant@test.fr" });
  });

  it("refuse (401) une session dont l'accès portail est révoqué", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    expect((await listTickets()).status).toBe(401);
    expect((await getTicket(new Request("http://x"), params("t-1"))).status).toBe(401);
    expect(prismaMock.ticket.findMany).not.toHaveBeenCalled();
    expect(prismaMock.ticket.findFirst).not.toHaveBeenCalled();
  });

  it("liste les tickets du seul locataire de la session (pas de recherche par email)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
    prismaMock.ticket.findMany.mockResolvedValue([] as never);

    const res = await listTickets();

    expect(res.status).toBe(200);
    expect(prismaMock.tenant.findMany).not.toHaveBeenCalled();
    expect(prismaMock.ticket.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: "tenant-1", societyId: "society-1" } })
    );
  });

  it("ne renvoie pas le ticket d'un autre locataire (404)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
    prismaMock.ticket.findFirst.mockResolvedValue(null);

    const res = await getTicket(new Request("http://x"), params("ticket-autre"));

    expect(res.status).toBe(404);
    expect(prismaMock.ticket.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "ticket-autre", tenantId: "tenant-1", societyId: "society-1" } })
    );
    expect(prismaMock.ticketMessage.updateMany).not.toHaveBeenCalled();
  });

  it("n'ajoute pas de message au ticket d'un autre locataire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
    prismaMock.ticket.findFirst.mockResolvedValue(null);

    const res = await postMessage(
      new Request("http://x", { method: "POST", body: JSON.stringify({ content: "Bonjour" }) }),
      params("clh3x2z4k0001qh8g7z1y2v3u")
    );

    expect(res.status).toBe(400);
    expect(prismaMock.ticket.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "clh3x2z4k0001qh8g7z1y2v3u", tenantId: "tenant-1", societyId: "society-1" } })
    );
    expect(prismaMock.ticketMessage.create).not.toHaveBeenCalled();
  });

  it("refuse la création d'un ticket sur un lot non loué par le locataire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ ...TENANT_ROW, isActive: true, entityType: "PERSONNE_PHYSIQUE" } as never);
    prismaMock.lease.count.mockResolvedValue(0 as never);

    const res = await createTicket(
      new Request("http://x", {
        method: "POST",
        body: JSON.stringify({
          subject: "Fuite",
          description: "Fuite sous l'évier",
          category: "PLOMBERIE",
          lotId: "clh3x2z4k0009qh8g7z1y2v9z",
        }),
      })
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Lot introuvable" });
    expect(prismaMock.ticket.create).not.toHaveBeenCalled();
  });
});
