import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

const { requireSocietyActionContext } = vi.hoisted(() => ({
  requireSocietyActionContext: vi.fn(),
}));
vi.mock("@/lib/action-society", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/action-society")>();
  return { ...actual, requireSocietyActionContext };
});

import { getChargeBudgetSummary } from "./charge-budget";

const mockBuildings = [
  { id: "building-1", name: "Residence A", city: "Paris" },
  { id: "building-2", name: "Residence B", city: "Lyon" },
];

const mockCharges = [
  {
    id: "c1",
    buildingId: "building-1",
    amount: 500,
    date: new Date("2024-03-15"),
    periodStart: new Date("2024-03-01"),
    periodEnd: new Date("2024-03-31"),
    category: { nature: "RECUPERABLE", recoverableRate: 100 },
  },
  {
    id: "c2",
    buildingId: "building-1",
    amount: 300,
    date: new Date("2024-07-20"),
    periodStart: new Date("2024-07-01"),
    periodEnd: new Date("2024-07-31"),
    category: { nature: "RECUPERABLE", recoverableRate: 100 },
  },
  {
    id: "c3",
    buildingId: "building-2",
    amount: 200,
    date: new Date("2024-05-10"),
    periodStart: new Date("2024-05-01"),
    periodEnd: new Date("2024-05-31"),
    category: { nature: "RECUPERABLE", recoverableRate: 100 },
  },
];

const leaseBase = {
  leaseType: "COMMERCIAL_369",
  leaseLots: [],
  amendments: [],
  status: "EN_COURS",
  startDate: new Date(2023, 0, 1),
  entryDate: null,
  endDate: null,
  exitDate: null,
  chargeProvisions: [{ label: "Provision sur charges" }],
};

const mockLeases = [
  { ...leaseBase, id: "lease-1", lotId: "lot-1", lot: { building: { id: "building-1" } } },
  { ...leaseBase, id: "lease-2", lotId: "lot-2", lot: { building: { id: "building-1" } } },
  { ...leaseBase, id: "lease-3", lotId: "lot-3", lot: { building: { id: "building-2" } } },
];

/** Lots des immeubles : tous loués, la part récupérable est entièrement imputable (A585). */
const mockLots = [
  { id: "lot-1", area: 50, commonShares: 500, number: "1", buildingId: "building-1" },
  { id: "lot-2", area: 50, commonShares: 500, number: "2", buildingId: "building-1" },
  { id: "lot-3", area: 50, commonShares: 1000, number: "3", buildingId: "building-2" },
];

/** Appels de loyer émis : une facture par mois avec sa ligne de provision. */
const monthlyCalls = (leaseId: string, provision: number, year = 2024, months = 12) =>
  Array.from({ length: months }, (_, m) => ({
    leaseId,
    periodStart: new Date(year, m, 1),
    periodEnd: new Date(year, m + 1, 0),
    lines: [
      { label: `Loyer — mois ${m + 1}`, totalHT: 700 },
      { label: `Provision sur charges — mois ${m + 1}`, totalHT: provision },
    ],
  }));

describe("getChargeBudgetSummary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSocietyActionContext.mockResolvedValue({ userId: "user-1" });
    prismaMock.building.findMany.mockResolvedValue(mockBuildings as never);
    prismaMock.charge.findMany.mockResolvedValue(mockCharges as never);
    prismaMock.lot.findMany.mockResolvedValue(mockLots as never);
    prismaMock.lease.findMany.mockResolvedValue(mockLeases as never);
    prismaMock.chargeRegularization.findMany.mockResolvedValue([]);
    prismaMock.invoice.findMany.mockResolvedValue([
      ...monthlyCalls("lease-1", 100),
      ...monthlyCalls("lease-2", 50),
      ...monthlyCalls("lease-3", 80),
    ] as never);
  });

  it("retourne une erreur si l'auth echoue", async () => {
    requireSocietyActionContext.mockRejectedValue(new Error("Acces refuse"));
    const result = await getChargeBudgetSummary("soc-1", 2024);
    expect(result.success).toBe(false);
  });

  it("retourne un tableau vide si aucun immeuble", async () => {
    prismaMock.building.findMany.mockResolvedValue([]);
    const result = await getChargeBudgetSummary("soc-1", 2024);
    expect(result.success).toBe(true);
    expect(result.data?.buildings).toHaveLength(0);
  });

  it("calcule les charges reelles par immeuble", async () => {
    const result = await getChargeBudgetSummary("soc-1", 2024);
    expect(result.success).toBe(true);
    const b1 = result.data?.buildings.find((b) => b.buildingId === "building-1");
    expect(b1?.actualCharges).toBe(800); // 500 + 300
    const b2 = result.data?.buildings.find((b) => b.buildingId === "building-2");
    expect(b2?.actualCharges).toBe(200);
  });

  it("sélectionne les charges par période couverte", async () => {
    await getChargeBudgetSummary("soc-1", 2024);

    expect(prismaMock.charge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          // Bornes élargies d'un jour, comme la régularisation (A584).
          periodStart: { lte: expect.any(Date) },
          periodEnd: { gte: expect.any(Date) },
        }),
      })
    );
  });

  it("calcule uniquement la quote-part récupérable sur la période budgétaire", async () => {
    prismaMock.charge.findMany.mockResolvedValue([
      {
        id: "c-overlap",
        buildingId: "building-1",
        amount: 620,
        date: new Date("2023-12-15"),
        periodStart: new Date("2023-12-01"),
        periodEnd: new Date("2024-01-31"),
        category: { nature: "RECUPERABLE", recoverableRate: 100 },
      },
      {
        id: "c-owner",
        buildingId: "building-1",
        amount: 999,
        date: new Date("2024-01-15"),
        periodStart: new Date("2024-01-01"),
        periodEnd: new Date("2024-01-31"),
        category: { nature: "PROPRIETAIRE", recoverableRate: 100 },
      },
      {
        id: "c-mixed",
        buildingId: "building-1",
        amount: 1000,
        date: new Date("2024-02-15"),
        periodStart: new Date("2024-02-01"),
        periodEnd: new Date("2024-02-29"),
        category: { nature: "MIXTE", recoverableRate: 40 },
      },
    ] as never);

    const result = await getChargeBudgetSummary("soc-1", 2024, "building-1");

    expect(result.success).toBe(true);
    expect(result.data?.buildings[0]?.actualCharges).toBe(710);
  });

  it("calcule les provisions appelées par immeuble pour l'annee", async () => {
    const result = await getChargeBudgetSummary("soc-1", 2024);
    const b1 = result.data?.buildings.find((b) => b.buildingId === "building-1");
    // Lease-1: 100/mois * 12 + Lease-2: 50/mois * 12 = 1200 + 600 = 1800
    expect(b1?.totalProvisions).toBe(1800);
  });

  it("calcule le solde (ecart provisions - charges reelles)", async () => {
    const result = await getChargeBudgetSummary("soc-1", 2024);
    const b1 = result.data?.buildings.find((b) => b.buildingId === "building-1");
    // 1800 provisions - 800 charges = +1000 (excedent)
    expect(b1?.balance).toBe(1000);
  });

  it("retourne les totaux globaux", async () => {
    const result = await getChargeBudgetSummary("soc-1", 2024);
    expect(result.data?.totals.actualCharges).toBe(1000); // 800 + 200
    expect(result.data?.totals.totalProvisions).toBe(2760); // 1800 + 960
  });

  it("A98 — provisions appelées (décompte finalisé, sinon appels émis), jamais les échéances du bail", async () => {
    // lease-1 : décompte finalisé à 900 € ; lease-2 : 9 appels de 50 € seulement.
    prismaMock.chargeRegularization.findMany.mockResolvedValue([{ leaseId: "lease-1", totalProvisions: 900 }] as never);
    prismaMock.invoice.findMany.mockResolvedValue([...monthlyCalls("lease-1", 100), ...monthlyCalls("lease-2", 50, 2024, 9)] as never);
    const result = await getChargeBudgetSummary("soc-1", 2024, "building-1");
    expect(result.data?.buildings.find((b) => b.buildingId === "building-1")?.totalProvisions).toBe(1350);
  });

  it("A142 — bail résilié le 30/06/2025, provision de 100 €/mois restée active : 0 € au budget 2026 (1 200 € auparavant)", async () => {
    prismaMock.building.findMany.mockResolvedValue([mockBuildings[0]] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      { ...leaseBase, id: "lease-1", lotId: "lot-1", status: "RESILIE", exitDate: new Date(2025, 5, 30), lot: { building: { id: "building-1" } } },
    ] as never);
    // Même un appel émis à tort après la sortie n'est pas compté.
    prismaMock.invoice.findMany.mockResolvedValue(monthlyCalls("lease-1", 100, 2026) as never);
    const result = await getChargeBudgetSummary("soc-1", 2026, "building-1");
    expect(result.data?.buildings[0]?.totalProvisions).toBe(0);
  });

  it("A142 — bail résilié le 30/06/2025 : seules les provisions de janvier à juin comptent au budget 2025", async () => {
    prismaMock.building.findMany.mockResolvedValue([mockBuildings[0]] as never);
    prismaMock.charge.findMany.mockResolvedValue([] as never);
    prismaMock.lease.findMany.mockResolvedValue([
      { ...leaseBase, id: "lease-1", lotId: "lot-1", status: "RESILIE", exitDate: new Date(2025, 5, 30), lot: { building: { id: "building-1" } } },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue(monthlyCalls("lease-1", 100, 2025) as never);
    const result = await getChargeBudgetSummary("soc-1", 2025, "building-1");
    expect(result.data?.buildings[0]?.totalProvisions).toBe(600);
  });
});
