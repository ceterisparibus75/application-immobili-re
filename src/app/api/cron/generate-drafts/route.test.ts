import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { leaseHoldersForTests, prismaMock } from "@/test/mocks/prisma";

const { getNextInvoiceNumber, sendDraftsReadyEmail } = vi.hoisted(() => ({
  getNextInvoiceNumber: vi.fn(),
  sendDraftsReadyEmail: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("@/actions/invoice-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/actions/invoice-shared")>()),
  getNextInvoiceNumber,
}));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/email", () => ({
  sendDraftsReadyEmail,
}));

import { GET } from "./route";


/**
 * Pièces déjà émises vues par la garde de chevauchement (relecture R13) : la tâche
 * relit, sous verrou, les appels qui chevauchent chaque période candidate.
 */
function existingPieces(pieces: Array<{ periodStart: Date; periodEnd: Date }>): (args: { where?: Record<string, unknown> }) => Promise<unknown[]> {
  return (async (args: { where?: Record<string, unknown> }) => {
    const where = (args?.where ?? {}) as { periodStart?: { lte?: Date }; periodEnd?: { gte?: Date } };
    const lte = where.periodStart?.lte;
    const gte = where.periodEnd?.gte;
    if (!lte || !gte) return [];
    return pieces.filter((p) => p.periodStart <= lte && p.periodEnd >= gte);
  });
}

describe("GET /api/cron/generate-drafts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-25T12:00:00.000Z"));
    vi.clearAllMocks();
    process.env.CRON_SECRET = "cron-secret";
    getNextInvoiceNumber.mockResolvedValue("AJHOLD-2026-0007");
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findMany.mockImplementation(existingPieces([{ periodStart: new Date(2026, 3, 1), periodEnd: new Date(2026, 3, 30) }]) as never);
    // Bail facturé jusqu'en avril (décision du 16/12/2026 : la tâche part de la dernière pièce).
    (prismaMock.invoice.groupBy as unknown as Mock).mockResolvedValue([{ leaseId: "lease-1", _max: { periodEnd: new Date(2026, 3, 30) } }] as never);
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

  it("titulaire du bail changé pendant la génération (fusion de locataires) : aucun brouillon, bail compté en erreur", async () => {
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
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont" },
      },
    ] as never);
    // La fusion a rattaché le bail à un autre locataire entre la lecture et le verrou.
    leaseHoldersForTests.set("lease-1", "tenant-conserve");

    const response = await GET(
      new Request("http://localhost/api/cron/generate-drafts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();

    expect(body).toMatchObject({ created: 0 });
    expect(body.errors).toEqual([
      "Bail lease-1: Le locataire de ce bail a changé pendant la génération (fusion de locataires ou changement de titulaire) : aucun appel n'a été créé pour ce bail. Relancez la génération.",
    ]);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  describe("A77 : sortie programmée", () => {
    const scheduledLease = (exitDate: string) => ({
      id: "lease-1",
      societyId: "society-1",
      tenantId: "tenant-1",
      startDate: new Date("2024-01-01T00:00:00.000Z"),
      endDate: null,
      exitDate: new Date(`${exitDate}T00:00:00.000Z`),
      status: "EN_COURS",
      paymentFrequency: "MENSUEL",
      billingTerm: "A_ECHOIR",
      currentRentHT: 3100,
      vatApplicable: false,
      vatRate: 20,
      rentFreeMonths: 0,
      progressiveRent: null,
      rentSteps: [],
      rentRevisions: [],
      amendments: [],
      chargeProvisions: [],
      lot: { number: "Lot 2", building: { name: "41 Rue de Paris" } },
      tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont" },
    });
    const authorized = () =>
      new Request("http://localhost/api/cron/generate-drafts", { headers: { Authorization: "Bearer cron-secret" } }) as never;

    it("facture la dernière période au prorata jusqu'à la sortie (10/05 : 10/31 j. de 3 100 €)", async () => {
      prismaMock.lease.findMany.mockResolvedValue([scheduledLease("2026-05-10")] as never);
      const body = await (await GET(authorized())).json();
      expect(body).toMatchObject({ created: 1, skipped: 0 });
      expect(prismaMock.invoice.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ status: "BROUILLON", totalHT: 1000 }),
      });
    });

    it("ne facture aucune période postérieure à la sortie", async () => {
      prismaMock.lease.findMany.mockResolvedValue([scheduledLease("2026-04-28")] as never);
      const body = await (await GET(authorized())).json();
      expect(body).toMatchObject({ created: 0, skipped: 1 });
      expect(prismaMock.invoice.create).not.toHaveBeenCalled();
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
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);
    // A520 : le récapitulatif part des brouillons marqués « courriel à envoyer ».
    prismaMock.invoice.findMany.mockImplementation((async (args: { where?: Record<string, unknown> }) =>
      args?.where && "draftNotificationPendingAt" in args.where
        ? [{
            id: "invoice-1",
            societyId: "society-1",
            status: "BROUILLON",
            invoiceNumber: null,
            totalTTC: 1000,
            dueDate: new Date("2026-05-01T00:00:00.000Z"),
            draftNotificationPendingAt: new Date("2026-04-25T12:00:00.000Z"),
            issueDate: new Date("2026-04-25T12:00:00.000Z"),
            leaseId: "lease-1",
            periodStart: new Date(2026, 4, 1),
            tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont" },
            lease: { startDate: new Date(2024, 0, 1), entryDate: null, lot: { number: "Lot 2", building: { name: "41 Rue de Paris" } } },
          }]
        : existingPieces([{ periodStart: new Date(2026, 3, 1), periodEnd: new Date(2026, 3, 30) }])(args)) as never);

    const response = await GET(
      new Request("http://localhost/api/cron/generate-drafts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();

    expect(body).toMatchObject({ success: true, created: 1, notified: 1 });
    // Réservation avant l'envoi : marque lue → NULL (revue R12).
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith({
      // Réservation : marque ET échec réel lus (relecture R24 ; colonne absente = NULL).
      where: { id: "invoice-1", draftNotificationPendingAt: new Date("2026-04-25T12:00:00.000Z"), draftNotificationFailedAt: null },
      data: { draftNotificationPendingAt: null },
    });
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

  it("sortie effective en cours de mois : loyer et provisions du brouillon proratisés", async () => {
    // Échéance de mai 2026 (31 j.), sortie le 10/05 : 1 000 × 10/31 = 322,58 ; 62 × 10/31 = 20
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "lease-1",
        societyId: "society-1",
        tenantId: "tenant-1",
        startDate: new Date(2024, 0, 1),
        endDate: new Date(2033, 0, 1),
        exitDate: new Date(2026, 4, 10),
        status: "EN_COURS",
        paymentFrequency: "MENSUEL",
        billingTerm: "A_ECHOIR",
        currentRentHT: 1000,
        vatApplicable: false,
        vatRate: 20,
        rentFreeMonths: 0,
        progressiveRent: null,
        rentSteps: [],
        rentRevisions: [],
        chargeProvisions: [{ monthlyAmount: 62, vatRate: 0, label: "Provision sur charges", startDate: new Date(2024, 0, 1), endDate: null }],
        lot: { number: "Lot 2", building: { name: "41 Rue de Paris" } },
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont" },
      },
    ] as never);

    await GET(
      new Request("http://localhost/api/cron/generate-drafts", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );

    const data = (prismaMock.invoice.create.mock.calls[0]![0] as { data: { lines: { create: Array<{ label: string; totalHT: number }> } } }).data;
    expect(data.lines.create.map((l) => l.totalHT)).toEqual([322.58, 20]);
    expect(data.lines.create[0]!.label).toContain("(prorata 10/31 j.)");
  });
});
