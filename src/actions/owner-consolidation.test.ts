import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

import { getConsolidatedBuildings, getConsolidatedLeases, getConsolidatedLoans } from "./owner";
import { buildingMarketValue } from "@/lib/building-market-value";

beforeEach(() => {
  vi.clearAllMocks();
  mockAuthSession(UserRole.GESTIONNAIRE);
  prismaMock.society.findMany.mockResolvedValue([{ id: "soc-1" }] as never);
});

// ── A82 : compte courant d'associé au solde courant ─────────────────────────

describe("getConsolidatedLoans — comptes courants d'associés (A82)", () => {
  it("reprend le solde courant (12 000 €) et non le montant initial (50 000 €)", async () => {
    prismaMock.loan.findMany.mockResolvedValue([
      {
        id: "cca-1", label: "CCA M. Martin", lender: "M. Martin", loanType: "COMPTE_COURANT",
        status: "EN_COURS", amount: 50000, currentBalance: 12000, interestRate: 0, insuranceRate: 0,
        durationMonths: 120, startDate: new Date("2024-01-01"), endDate: new Date("2034-01-01"),
        amortizationLines: [], building: null, society: { id: "soc-1", name: "SCI Martin" },
      },
    ] as never);

    const r = await getConsolidatedLoans();
    expect(r.success).toBe(true);
    expect(r.data![0].remainingBalance).toBe(12000);
    expect(r.data![0].amount).toBe(50000);
  });

  it("compte courant sans solde enregistré : 0 €", async () => {
    prismaMock.loan.findMany.mockResolvedValue([
      {
        id: "cca-2", label: "CCA", lender: null, loanType: "COMPTE_COURANT",
        status: "EN_COURS", amount: 50000, currentBalance: null, interestRate: 0, insuranceRate: 0,
        durationMonths: 120, startDate: new Date("2024-01-01"), endDate: new Date("2034-01-01"),
        amortizationLines: [], building: null, society: { id: "soc-1", name: "SCI" },
      },
    ] as never);
    const r = await getConsolidatedLoans();
    expect(r.data![0].remainingBalance).toBe(0);
  });
});

// ── A83 : baux supprimés exclus ─────────────────────────────────────────────

describe("consolidation — baux supprimés exclus (A83)", () => {
  it("la liste consolidée des baux filtre deletedAt", async () => {
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    await getConsolidatedLeases();
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ societyId: { in: ["soc-1"] }, deletedAt: null }) }),
    );
  });

  it("le loyer consolidé des immeubles ne lit que les baux non supprimés", async () => {
    prismaMock.building.findMany.mockResolvedValue([] as never);
    await getConsolidatedBuildings();
    const args = prismaMock.building.findMany.mock.calls[0][0] as {
      include: { lots: { select: { leases: { where: Record<string, unknown> } } } };
    };
    // Règle d'occupation à la date du jour (A349) : bail non supprimé, commencé.
    expect(args.include.lots.select.leases.where).toMatchObject({ deletedAt: null, startDate: { lte: expect.any(Date) } });
  });
});

// ── A84 : valeur vénale consolidée ──────────────────────────────────────────

describe("getConsolidatedBuildings — valeur vénale (A84)", () => {
  const building = {
    id: "b-1", name: "Résidence", city: "Lyon", buildingType: "HABITATION", totalArea: 100,
    acquisitionPrice: 180000, acquisitionFees: 0, acquisitionTaxes: 0, acquisitionOtherCosts: 0, worksCost: 0,
    marketValue: 250000, additionalAcquisitions: [], lots: [],
    society: { id: "soc-1", name: "SCI" },
  };

  it("sans évaluation IA terminée, retient la valeur de marché saisie (250 000 €)", async () => {
    prismaMock.building.findMany.mockResolvedValue([{ ...building, propertyValuations: [] }] as never);
    const r = await getConsolidatedBuildings();
    expect(r.data![0].venalValue).toBe(250000);
  });

  it("l'évaluation IA terminée reste prioritaire", async () => {
    prismaMock.building.findMany.mockResolvedValue([
      { ...building, propertyValuations: [{ estimatedValueMid: 270000 }] },
    ] as never);
    const r = await getConsolidatedBuildings();
    expect(r.data![0].venalValue).toBe(270000);
  });

  it("à défaut de valeur de marché, prix d'acquisition, comme le tableau de bord", async () => {
    prismaMock.building.findMany.mockResolvedValue([
      { ...building, marketValue: null, propertyValuations: [] },
    ] as never);
    const r = await getConsolidatedBuildings();
    expect(r.data![0].venalValue).toBe(180000);
  });

  it("n'interroge que les évaluations terminées avec une valeur", async () => {
    prismaMock.building.findMany.mockResolvedValue([] as never);
    await getConsolidatedBuildings();
    const args = prismaMock.building.findMany.mock.calls[0][0] as {
      include: { propertyValuations: { where: Record<string, unknown> } };
    };
    expect(args.include.propertyValuations.where).toEqual({ status: "COMPLETED", estimatedValueMid: { not: null } });
  });
});

describe("buildingMarketValue", () => {
  it("applique l'ordre évaluation IA, valeur de marché, prix d'acquisition", () => {
    expect(buildingMarketValue({ aiValue: 1, marketValue: 2, acquisitionPrice: 3 })).toBe(1);
    expect(buildingMarketValue({ aiValue: null, marketValue: 2, acquisitionPrice: 3 })).toBe(2);
    expect(buildingMarketValue({ marketValue: null, acquisitionPrice: 3 })).toBe(3);
    expect(buildingMarketValue({})).toBeNull();
  });
});
