import { beforeEach, describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { collectBuildingData, collectLeaseData } from "./data-collector";

const TODAY = new Date(2026, 11, 15); // 15 décembre 2026

function makeBuilding(overrides: Record<string, unknown> = {}) {
  return {
    name: "Atlas",
    addressLine1: "1 rue de la Paix",
    addressLine2: null,
    city: "Lyon",
    postalCode: "69001",
    country: "France",
    buildingType: "IMMEUBLE",
    yearBuilt: 1990,
    totalArea: 500,
    acquisitionPrice: null,
    acquisitionDate: null,
    marketValue: 600_000,
    description: null,
    latitude: null,
    longitude: null,
    acquisitionPdfAnalysis: null,
    lots: [],
    charges: [],
    maintenances: [],
    diagnostics: [],
    documents: [],
    loans: [],
    ...overrides,
  };
}

function mockBuilding(overrides: Record<string, unknown> = {}) {
  prismaMock.building.findFirstOrThrow.mockResolvedValue(makeBuilding(overrides) as never);
  prismaMock.expertReport.findMany.mockResolvedValue([]);
  prismaMock.comparableSale.findMany.mockResolvedValue([]);
}

describe("collectBuildingData — audit du 17/12/2026", () => {
  beforeEach(() => {
    prismaMock.building.findFirstOrThrow.mockReset();
  });

  it("A54 — transmet le capital restant dû et la mensualité en vigueur, pas ceux de la dernière échéance", async () => {
    mockBuilding({
      loans: [
        {
          amount: 30_000,
          interestRate: 3,
          lender: "Banque",
          amortizationLines: [
            { period: 1, dueDate: new Date(2026, 10, 25), remainingBalance: 20_000, totalPayment: 10_100 },
            { period: 2, dueDate: new Date(2026, 11, 25), remainingBalance: 10_000, totalPayment: 10_075 },
            { period: 3, dueDate: new Date(2027, 0, 25), remainingBalance: 0, totalPayment: 10_050 },
          ],
        },
      ],
    });

    const data = await collectBuildingData("s1", "b1", TODAY);

    expect(data.loans).toEqual([
      { amount: 30_000, remainingBalance: 20_000, monthlyPayment: 10_100, interestRate: 3, lender: "Banque" },
    ]);
  });

  it("A54 — sans échéance passée, transmet le capital emprunté", async () => {
    mockBuilding({
      loans: [
        {
          amount: 30_000,
          interestRate: null,
          lender: null,
          amortizationLines: [
            { period: 1, dueDate: new Date(2027, 0, 25), remainingBalance: 20_000, totalPayment: 10_100 },
          ],
        },
      ],
    });

    const data = await collectBuildingData("s1", "b1", TODAY);

    expect(data.loans?.[0]).toMatchObject({ remainingBalance: 30_000, monthlyPayment: 10_100 });
  });

  it("A56 — retient le loyer en vigueur, pas une révision validée à effet futur", async () => {
    mockBuilding({
      lots: [
        {
          id: "lot1",
          number: "1",
          lotType: "COMMERCIAL",
          area: 100,
          status: "OCCUPE",
          marketRentValue: null,
          leases: [
            {
              id: "l1",
              lotId: "lot1",
              status: "EN_COURS",
              currentRentHT: 1_100, // révision validée, effet au 01/01/2027
              paymentFrequency: "MENSUEL",
              startDate: new Date(2020, 0, 1),
              endDate: null,
              leaseType: "COMMERCIAL",
              indexType: "ILC",
              rentRevisions: [{ effectiveDate: new Date(2027, 0, 1), previousRentHT: 1_000, newRentHT: 1_100 }],
              tenant: { firstName: null, lastName: null, companyName: "ACME", entityType: "PERSONNE_MORALE" },
            },
          ],
        },
      ],
    });

    const data = await collectBuildingData("s1", "b1", TODAY);

    expect(data.occupancy.leases[0].annualRent).toBe(12_000);
    expect(data.occupancy.totalAnnualRent).toBe(12_000);
  });

  it("A57 — travaux réalisés retenus sur leur date de réalisation, travaux futurs transmis à part", async () => {
    mockBuilding({
      maintenances: [
        { title: "Ravalement", cost: 15_000, scheduledAt: null, completedAt: new Date(2026, 10, 10) },
        { title: "Toiture", cost: 40_000, scheduledAt: new Date(2027, 4, 1), completedAt: null },
        { title: "Chaudière", cost: 8_000, scheduledAt: new Date(2026, 5, 1), completedAt: null },
      ],
    });

    const data = await collectBuildingData("s1", "b1", TODAY);

    expect(data.financials.recentWorks).toEqual([
      { description: "Ravalement", amount: 15_000, date: new Date(2026, 10, 10).toISOString().split("T")[0] },
      { description: "Chaudière", amount: 8_000, date: new Date(2026, 5, 1).toISOString().split("T")[0] },
    ]);
    expect(data.financials.plannedWorks).toEqual([
      { description: "Toiture", amount: 40_000, date: new Date(2027, 4, 1).toISOString().split("T")[0] },
    ]);
    // La requête retient la date de réalisation, à défaut la date prévisionnelle
    const args = prismaMock.building.findFirstOrThrow.mock.calls[0][0] as unknown as {
      include: { maintenances: { where: { OR: unknown[] } } };
    };
    expect(args.include.maintenances.where.OR).toHaveLength(2);
  });

  it("A58 — charges mixtes : seule la part non récupérable reste au propriétaire", async () => {
    mockBuilding({
      charges: [
        { amount: 1_000, category: { nature: "MIXTE", recoverableRate: 80 } },
        { amount: 500, category: { nature: "PROPRIETAIRE", recoverableRate: null } },
        { amount: 700, category: { nature: "RECUPERABLE", recoverableRate: 100 } },
      ],
    });

    const data = await collectBuildingData("s1", "b1", TODAY);

    expect(data.occupancy.totalAnnualCharges).toBe(700); // 200 + 500 + 0
    expect(data.financials.annualCharges).toBe(700);
  });
});

describe("collectLeaseData — loyer en vigueur (A56)", () => {
  it("ne transmet pas une révision validée à effet futur", async () => {
    prismaMock.lease.findFirstOrThrow.mockResolvedValue({
      leaseType: "COMMERCIAL",
      startDate: new Date(2020, 0, 1),
      endDate: null,
      durationMonths: 108,
      currentRentHT: 1_100,
      baseRentHT: 900,
      paymentFrequency: "MENSUEL",
      vatApplicable: true,
      vatRate: 20,
      indexType: "ILC",
      baseIndexValue: null,
      rentFreeMonths: null,
      entryFee: null,
      rentRevisions: [{ effectiveDate: new Date(2099, 0, 1), previousRentHT: 1_000, newRentHT: 1_100 }],
      lot: {
        lotType: "COMMERCIAL",
        area: 100,
        floor: null,
        description: null,
        marketRentValue: null,
        building: {
          name: "Atlas", addressLine1: "1 rue", addressLine2: null, city: "Lyon", postalCode: "69001",
          buildingType: "IMMEUBLE", yearBuilt: null, totalArea: null, latitude: null, longitude: null,
        },
      },
      tenant: { entityType: "PERSONNE_MORALE", firstName: null, lastName: null, companyName: "ACME" },
    } as never);

    const data = await collectLeaseData("s1", "l1");

    expect(data.lease.currentRentHT).toBe(1_000);
    expect(data.lease.currentAnnualRentHT).toBe(12_000);
  });

  it("A199 — charge les avenants de loyer : avenant à 1 200 € au 01/01/2027 non appliqué avant son effet", async () => {
    prismaMock.lease.findFirstOrThrow.mockResolvedValue({
      leaseType: "COMMERCIAL", startDate: new Date(2020, 0, 1), endDate: null, durationMonths: 108,
      currentRentHT: 1_200, baseRentHT: 900, paymentFrequency: "MENSUEL", vatApplicable: true, vatRate: 20,
      indexType: "ILC", baseIndexValue: null, rentFreeMonths: null, entryFee: null,
      rentRevisions: [],
      amendments: [{ effectiveDate: new Date(2099, 0, 1), previousRentHT: 1_000, newRentHT: 1_200 }],
      lot: {
        lotType: "COMMERCIAL", area: 100, floor: null, description: null, marketRentValue: null,
        building: {
          name: "Atlas", addressLine1: "1 rue", addressLine2: null, city: "Lyon", postalCode: "69001",
          buildingType: "IMMEUBLE", yearBuilt: null, totalArea: null, latitude: null, longitude: null,
        },
      },
      tenant: { entityType: "PERSONNE_MORALE", firstName: null, lastName: null, companyName: "ACME" },
    } as never);

    const data = await collectLeaseData("s1", "l1");

    const args = prismaMock.lease.findFirstOrThrow.mock.calls[0]![0] as { include: Record<string, unknown> };
    expect(args.include.amendments).toBeDefined();
    expect(data.lease.currentRentHT).toBe(1_000);
  });
});

// ─── Audit du 15/12/2026 : A349 (bail à effet futur) et A351 (charges postérieures) ───

describe("collectBuildingData — date de référence (audit du 15/12/2026)", () => {
  beforeEach(() => {
    prismaMock.building.findFirstOrThrow.mockReset();
  });

  const tenant = { companyName: "SCI", firstName: null, lastName: null, entityType: "PERSONNE_MORALE" };
  const lease = (id: string, startDate: Date) => ({
    id, lotId: "lot-A", status: "EN_COURS", startDate, endDate: null, exitDate: null, deletedAt: null,
    currentRentHT: 1000, paymentFrequency: "MENSUEL", leaseType: "COMMERCIAL_369", indexType: null,
    rentRevisions: [], amendments: [], leaseLots: [{ lotId: "lot-A" }], tenant,
  });

  it("A349 — un bail qui commence le 01/01/2027 n'apporte au 15/12/2026 ni occupation ni loyer ; transmis à part", async () => {
    const futureLease = lease("l-futur", new Date(2027, 0, 1));
    mockBuilding({
      totalArea: 100,
      lots: [{
        id: "lot-A", number: "A", area: 100, lotType: "COMMERCIAL", status: "OCCUPE", marketRentValue: null,
        leases: [futureLease], leaseLots: [], _count: { leases: 1, leaseLots: 1 },
      }],
    });

    const { occupancy } = await collectBuildingData("s1", "b1", TODAY);

    expect(occupancy.occupancyRate).toBe(0);
    expect(occupancy.totalAnnualRent).toBe(0);
    expect(occupancy.leases).toEqual([]);
    expect(occupancy.vacantUnits).toHaveLength(1);
    expect(occupancy.upcomingLeases).toEqual([expect.objectContaining({ tenant: "SCI", annualRent: 12_000, startDate: expect.stringMatching(/^202[67]-/) })]);

    // Requête : règle d'occupation des rapports à la date de référence, plus les baux à venir.
    const args = prismaMock.building.findFirstOrThrow.mock.calls[0]![0] as { include: { lots: { include: { leases: { where: unknown } } } } };
    expect(args.include.lots.include.leases.where).not.toEqual({ status: "EN_COURS" });
    expect(JSON.stringify(args.include.lots.include.leases.where)).toContain("startDate");
  });

  it("A349 — un bail commencé occupe le lot et porte le loyer", async () => {
    const current = lease("l-1", new Date(2020, 0, 1));
    mockBuilding({
      totalArea: 100,
      lots: [{
        id: "lot-A", number: "A", area: 100, lotType: "COMMERCIAL", status: "OCCUPE", marketRentValue: null,
        leases: [current], leaseLots: [{ lease: current }], _count: { leases: 1, leaseLots: 1 },
      }],
    });

    const { occupancy } = await collectBuildingData("s1", "b1", TODAY);

    expect(occupancy.occupancyRate).toBe(100);
    expect(occupancy.totalAnnualRent).toBe(12_000);
    expect(occupancy.upcomingLeases).toBeUndefined();
  });

  it("A351 — charges bornées à la fin du jour de référence : 500 € et non 5 000 €", async () => {
    const items = [
      { date: new Date(2026, 1, 1), amount: 500 },
      { date: new Date(2028, 1, 1), amount: 4500 },
    ].map((c) => ({ ...c, category: { nature: "PROPRIETAIRE", recoverableRate: null } }));
    mockBuilding();
    prismaMock.building.findFirstOrThrow.mockImplementationOnce((async (args: { include: { charges: { where: { date: { gte?: Date; lt?: Date; lte?: Date } } } } }) => {
      const { gte, lt, lte } = args.include.charges.where.date;
      return makeBuilding({
        charges: items.filter((i) => (!gte || i.date >= gte) && (!lt || i.date < lt) && (!lte || i.date <= lte)),
      });
    }) as never);

    const valuation = await collectBuildingData("s1", "b1", TODAY);

    expect(valuation.occupancy.totalAnnualCharges).toBe(500);
    expect(valuation.financials.annualCharges).toBe(500);
    const where = (prismaMock.building.findFirstOrThrow.mock.calls[0]![0] as { include: { charges: { where: { date: { lt: Date } } } } }).include.charges.where;
    // Fin du 15/12/2026 à Paris (borne exclusive : minuit Paris du 16/12/2026).
    expect(where.date.lt.toISOString()).toBe("2026-12-15T23:00:00.000Z");
  });
});

describe("getTenantLabelForAi — revue de sécurité du 20/12/2026", () => {
  it("ne transmet jamais le nom d'une personne physique", async () => {
    const { getTenantLabelForAi } = await import("./data-collector");
    expect(getTenantLabelForAi({ entityType: "PERSONNE_PHYSIQUE", firstName: "Jeanne", lastName: "Martin", companyName: null }))
      .toBe("Locataire particulier");
  });

  it("garde la raison sociale d'une personne morale", async () => {
    const { getTenantLabelForAi } = await import("./data-collector");
    expect(getTenantLabelForAi({ entityType: "PERSONNE_MORALE", firstName: null, lastName: null, companyName: "Boulangerie SARL" }))
      .toBe("Boulangerie SARL");
  });
});
