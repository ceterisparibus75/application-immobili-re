import { beforeEach, describe, expect, it, vi } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";

const { getNextInvoiceNumber, sendDraftsReadyEmail } = vi.hoisted(() => ({
  getNextInvoiceNumber: vi.fn(),
  sendDraftsReadyEmail: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("@/actions/invoice-shared", () => ({
  getNextInvoiceNumber,
}));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/email", () => ({
  sendDraftsReadyEmail,
}));

import { GET } from "./route";

describe("GET /api/cron/generate-drafts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-25T12:00:00.000Z"));
    vi.clearAllMocks();
    process.env.CRON_SECRET = "cron-secret";
    getNextInvoiceNumber.mockResolvedValue("AJHOLD-2026-0007");
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: "invoice-1", invoiceNumber: null } as never);
    prismaMock.society.findUnique.mockResolvedValue({ id: "society-1", name: "AJ Holding" } as never);
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
  });

  it("refuse les appels sans secret cron", async () => {
    const response = await GET(new Request("http://localhost/api/cron/generate-drafts") as never);
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body).toEqual({ error: "Non autorise" });
    expect(prismaMock.lease.findMany).not.toHaveBeenCalled();
  });

  it("cree les brouillons J-15 avec la numerotation partagee de la societe", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-1",
        societyId: "society-1",
        tenantId: "tenant-1",
        startDate: new Date("2024-01-01T00:00:00.000Z"),
        endDate: new Date("2033-01-01T00:00:00.000Z"),
        paymentFrequency: "MENSUEL",
        billingTerm: "A_ECHOIR",
        currentRentHT: 1000,
        vatApplicable: false,
        vatRate: 20,
        rentFreeMonths: 0,
        progressiveRent: null,
        rentSteps: [],
        chargeProvisions: [],
        lot: {
          number: "Lot 2",
          building: { name: "41 Rue de Paris" },
        },
        tenant: {
          entityType: "PERSONNE_PHYSIQUE",
          companyName: null,
          firstName: "Jean",
          lastName: "Dupont",
        },
      },
    ] as never);

    const response = await GET(
      new Request("http://localhost/api/cron/generate-drafts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, created: 1, skipped: 0, errors: [] });
    expect(prismaMock.invoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        societyId: "society-1",
        tenantId: "tenant-1",
        leaseId: "lease-1",
        invoiceType: "APPEL_LOYER",
        status: "BROUILLON",
        totalHT: 1000,
        totalVAT: 0,
        totalTTC: 1000,
      }),
    });
  });

  it("envoie un email de récap aux gestionnaires de la société", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-1",
        societyId: "society-1",
        tenantId: "tenant-1",
        startDate: new Date("2024-01-01T00:00:00.000Z"),
        endDate: new Date("2033-01-01T00:00:00.000Z"),
        paymentFrequency: "MENSUEL",
        billingTerm: "A_ECHOIR",
        currentRentHT: 1000,
        vatApplicable: false,
        vatRate: 20,
        rentFreeMonths: 0,
        progressiveRent: null,
        rentSteps: [],
        chargeProvisions: [],
        lot: { number: "Lot 2", building: { name: "41 Rue de Paris" } },
        tenant: {
          entityType: "PERSONNE_PHYSIQUE",
          companyName: null,
          firstName: "Jean",
          lastName: "Dupont",
        },
      },
    ] as never);
    prismaMock.userSociety.findMany.mockResolvedValue([
      { user: { email: "gestionnaire@aj.fr", firstName: "Marie", lastName: "Martin" } },
    ] as never);

    const response = await GET(
      new Request("http://localhost/api/cron/generate-drafts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();

    expect(body).toMatchObject({ success: true, created: 1, notified: 1 });
    expect(sendDraftsReadyEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "gestionnaire@aj.fr",
        recipientName: "Marie Martin",
        societyName: "AJ Holding",
        drafts: [
          expect.objectContaining({
            tenantName: "Jean Dupont",
            lotLabel: "41 Rue de Paris - Lot Lot 2",
            totalTTC: 1000,
          }),
        ],
      })
    );
  });

  function leaseWithRevisions(revisions: Array<{ effectiveDate: Date; previousRentHT: number; newRentHT: number }>) {
    return {
      id: "lease-1",
      societyId: "society-1",
      tenantId: "tenant-1",
      startDate: new Date("2024-01-01T00:00:00.000Z"),
      endDate: new Date("2033-01-01T00:00:00.000Z"),
      paymentFrequency: "MENSUEL",
      billingTerm: "A_ECHOIR",
      // currentRentHT est déjà à jour de la dernière révision validée
      currentRentHT: 1050,
      vatApplicable: false,
      vatRate: 20,
      rentFreeMonths: 0,
      progressiveRent: null,
      rentSteps: [],
      rentRevisions: revisions,
      chargeProvisions: [],
      lot: { number: "Lot 2", building: { name: "41 Rue de Paris" } },
      tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont" },
    };
  }

  it("révision validée en avance : le brouillon de mai garde l'ancien loyer", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      leaseWithRevisions([{ effectiveDate: new Date(2026, 5, 1), previousRentHT: 1000, newRentHT: 1050 }]),
    ] as never);

    await GET(
      new Request("http://localhost/api/cron/generate-drafts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );

    expect(prismaMock.invoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ totalHT: 1000, totalTTC: 1000 }),
    });
  });

  it("révision prenant effet dans la période : ventilation avant / après", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      leaseWithRevisions([{ effectiveDate: new Date(2026, 4, 16), previousRentHT: 1000, newRentHT: 1050 }]),
    ] as never);

    await GET(
      new Request("http://localhost/api/cron/generate-drafts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );

    const call = prismaMock.invoice.create.mock.calls[0][0] as unknown as {
      data: { totalHT: number; lines: { create: Array<{ label: string; totalHT: number }> } };
    };
    expect(call.data.lines.create).toHaveLength(2);
    expect(call.data.lines.create[0].totalHT).toBeCloseTo(1000 * 15 / 31, 2);
    expect(call.data.lines.create[1].totalHT).toBeCloseTo(1050 * 16 / 31, 2);
    expect(call.data.lines.create[0].label).toContain("avant révision");
  });

  it("n'envoie pas d'email si aucun brouillon n'est créé", async () => {
    prismaMock.lease.findMany.mockResolvedValue([] as never);

    const response = await GET(
      new Request("http://localhost/api/cron/generate-drafts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();

    expect(body).toMatchObject({ success: true, created: 0, notified: 0 });
    expect(sendDraftsReadyEmail).not.toHaveBeenCalled();
  });
});
