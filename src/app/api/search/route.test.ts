import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({
  requireActiveSocietyRouteContext,
}));

import { GET } from "./route";

describe("GET /api/search", () => {
  beforeEach(() => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1" } as never);
    requireActiveSocietyRouteContext.mockReset();
    requireActiveSocietyRouteContext.mockResolvedValue({
      societyId: "society-1",
      userId: "user-1",
    });
  });

  it("ignore la catégorie non autorisée avant toute consultation de documents", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.userSociety.findUnique.mockResolvedValue({
      role: "GESTIONNAIRE", modulePermissions: { contacts: ["read"], documents: [] },
    } as never);
    const response = await GET(new Request("http://localhost/api/search?q=bail&type=document") as never);
    expect(await response.json()).toEqual({ data: [] });
    expect(prismaMock.document.findMany).not.toHaveBeenCalled();
  });

  it("renvoie des liens profonds vers les documents trouves", async () => {
    prismaMock.document.findMany.mockResolvedValue([
      {
        id: "doc 1/2",
        fileName: "Bail commercial.pdf",
        category: "lease",
        description: "Bail signe",
      },
    ] as never);

    const response = await GET(
      new Request("http://localhost/api/search?q=bail&type=document") as never
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual([
      {
        id: "doc 1/2",
        type: "document",
        title: "Bail commercial.pdf",
        subtitle: "lease",
        href: "/documents?documentId=doc%201%2F2",
      },
    ]);
    expect(prismaMock.document.findMany).toHaveBeenCalledWith({
      where: {
        societyId: "society-1",
        deletedAt: null,
        OR: [
          { fileName: { contains: "bail", mode: "insensitive" } },
          { description: { contains: "bail", mode: "insensitive" } },
          { category: { contains: "bail", mode: "insensitive" } },
        ],
      },
      take: 20,
      select: { id: true, fileName: true, category: true, description: true },
    });
  });

  it("retrouve un compte bancaire avec solde et lien profond", async () => {
    prismaMock.bankAccount.findMany.mockResolvedValue([
      {
        id: "bank-1",
        accountName: "Compte LCL exploitation",
        bankName: "LCL",
        currentBalance: 1234.56,
      },
    ] as never);

    const response = await GET(
      new Request("http://localhost/api/search?q=lcl&type=bankAccount") as never
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual([
      {
        id: "bank-1",
        type: "bankAccount",
        title: "Compte LCL exploitation",
        subtitle: "LCL",
        href: "/banque/bank-1",
        meta: "1\u202f234,56\u00a0€",
      },
    ]);
    expect(prismaMock.bankAccount.findMany).toHaveBeenCalledWith({
      where: {
        societyId: "society-1",
        OR: [
          { accountName: { contains: "lcl", mode: "insensitive" } },
          { bankName: { contains: "lcl", mode: "insensitive" } },
        ],
      },
      take: 20,
      select: {
        id: true,
        accountName: true,
        bankName: true,
        currentBalance: true,
      },
    });
  });

  it("retrouve les tickets locataires par sujet et locataire", async () => {
    prismaMock.ticket.findMany.mockResolvedValue([
      {
        id: "ticket-1",
        ticketNumber: "TK-2026-0001",
        subject: "Fuite salle de bain",
        status: "OUVERT",
        priority: "HAUTE",
        tenant: { companyName: null, firstName: "Alice", lastName: "Martin" },
      },
    ] as never);

    const response = await GET(
      new Request("http://localhost/api/search?q=fuite&type=ticket") as never
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual([
      {
        id: "ticket-1",
        type: "ticket",
        title: "TK-2026-0001 - Fuite salle de bain",
        subtitle: "Alice Martin",
        href: "/tickets/ticket-1",
        meta: "OUVERT",
      },
    ]);
  });

  it("A206 — n'interroge jamais les baux, documents et locataires supprimés logiquement", async () => {
    prismaMock.building.findMany.mockResolvedValue([] as never);
    prismaMock.lot.findMany.mockResolvedValue([] as never);
    prismaMock.tenant.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.contact.findMany.mockResolvedValue([] as never);
    prismaMock.document.findMany.mockResolvedValue([] as never);
    prismaMock.bankAccount.findMany.mockResolvedValue([] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.supplierInvoice.findMany.mockResolvedValue([] as never);
    prismaMock.ticket.findMany.mockResolvedValue([] as never);
    prismaMock.reportSchedule.findMany.mockResolvedValue([] as never);

    await GET(new Request("http://localhost/api/search?q=dupont") as never);

    for (const model of [prismaMock.tenant, prismaMock.lease, prismaMock.document]) {
      expect(model.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ deletedAt: null }) }),
      );
    }
  });

  it("ne remonte ni les factures, ni les tickets, ni les baux d'un locataire supprimé", async () => {
    for (const model of [
      prismaMock.building, prismaMock.lot, prismaMock.tenant, prismaMock.invoice, prismaMock.lease,
      prismaMock.contact, prismaMock.document, prismaMock.bankAccount, prismaMock.charge,
      prismaMock.supplierInvoice, prismaMock.ticket, prismaMock.reportSchedule,
    ]) {
      (model.findMany as unknown as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue([]);
    }

    await GET(new Request("http://localhost/api/search?q=dupont") as never);

    for (const model of [prismaMock.invoice, prismaMock.ticket, prismaMock.lease]) {
      expect(model.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ tenant: { deletedAt: null } }) }),
      );
    }
  });
});
