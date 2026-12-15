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

import { getTenantChargeDetail } from "./charge-tenant-detail";

const mockLease = (id: string, tenantFirstName: string, tenantLastName: string, lotNumber: string, monthly: number) => ({
  id,
  tenantId: `tenant-${id}`,
  tenant: {
    id: `tenant-${id}`,
    entityType: "PERSONNE_PHYSIQUE",
    firstName: tenantFirstName,
    lastName: tenantLastName,
    companyName: null,
  },
  status: "EN_COURS",
  startDate: new Date(2023, 0, 1),
  entryDate: null,
  endDate: null,
  exitDate: null,
  lot: { number: lotNumber },
  // Paramètre du bail (provision mensuelle) : n'est PLUS la source des provisions affichées.
  monthly,
  chargeProvisions: [{ label: "Provision sur charges" }],
});

/** Appels de loyer émis : une facture par mois avec sa ligne de provision. */
const monthlyCalls = (leaseId: string, provision: number, months = 12, year = 2024) =>
  Array.from({ length: months }, (_, m) => ({
    leaseId,
    periodStart: new Date(year, m, 1),
    periodEnd: new Date(year, m + 1, 0),
    lines: [
      { label: `Loyer A01 — mois ${m + 1}`, totalHT: 800 },
      { label: `Provision sur charges — mois ${m + 1}`, totalHT: provision },
    ],
  }));

describe("getTenantChargeDetail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSocietyActionContext.mockResolvedValue({ userId: "user-1", societyId: "soc-1" });
  });

  it("retourne une erreur si non autorise", async () => {
    requireSocietyActionContext.mockRejectedValue(new Error("Non autorise"));
    const result = await getTenantChargeDetail("soc-1", "building-1", 2024);
    expect(result.success).toBe(false);
  });

  it("retourne une liste vide si aucun bail", async () => {
    prismaMock.lease.findMany.mockResolvedValue([]);
    prismaMock.chargeRegularization.findMany.mockResolvedValue([]);
    const result = await getTenantChargeDetail("soc-1", "building-1", 2024);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toHaveLength(0);
  });

  it("retourne les provisions appelées par locataire (lignes des appels émis)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      mockLease("l1", "Jean", "Dupont", "A01", 100),
      mockLease("l2", "Marie", "Martin", "A02", 50),
    ] as never);
    prismaMock.chargeRegularization.findMany.mockResolvedValue([]);
    prismaMock.invoice.findMany.mockResolvedValue([...monthlyCalls("l1", 100), ...monthlyCalls("l2", 50)] as never);

    const result = await getTenantChargeDetail("soc-1", "building-1", 2024);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toHaveLength(2);
      const jean = result.data?.find((r) => r.tenantName === "Jean Dupont");
      expect(jean?.totalProvisions).toBe(1200);
      expect(jean?.lotNumber).toBe("A01");
    }
  });

  it("enrichit avec les donnees de regularisation si disponible", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      mockLease("l1", "Jean", "Dupont", "A01", 100),
    ] as never);
    prismaMock.chargeRegularization.findMany.mockResolvedValue([
      {
        leaseId: "l1",
        fiscalYear: 2024,
        totalCharges: 1500,
        totalProvisions: 1200,
        balance: 300,
        isFinalized: true,
      },
    ] as never);

    const result = await getTenantChargeDetail("soc-1", "building-1", 2024);
    expect(result.success).toBe(true);
    if (result.success) {
      const jean = result.data?.[0];
      expect(jean?.hasRegularization).toBe(true);
      expect(jean?.balance).toBe(300);
      expect(jean?.totalChargesAllocated).toBe(1500);
    }
  });

  it("marque une PERSONNE_MORALE avec le nom de societe", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: "l1",
        tenantId: "tenant-l1",
        tenant: { id: "tenant-l1", entityType: "PERSONNE_MORALE", firstName: null, lastName: null, companyName: "SARL Immoval" },
        status: "EN_COURS",
        startDate: new Date(2023, 0, 1),
        entryDate: null,
        endDate: null,
        exitDate: null,
        lot: { number: "B01" },
        chargeProvisions: [],
      },
    ] as never);
    prismaMock.chargeRegularization.findMany.mockResolvedValue([]);

    const result = await getTenantChargeDetail("soc-1", "building-1", 2024);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data?.[0]?.tenantName).toBe("SARL Immoval");
    }
  });

  it("A98 — décompte finalisé (900 € appelés) : ses montants, pas les 1 200 € du bail", async () => {
    prismaMock.lease.findMany.mockResolvedValue([mockLease("l1", "Jean", "Dupont", "A01", 100)] as never);
    prismaMock.chargeRegularization.findMany.mockResolvedValue([
      { leaseId: "l1", fiscalYear: 2024, totalCharges: 1100, totalProvisions: 900, balance: 200, isFinalized: true },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue(monthlyCalls("l1", 100) as never);

    const result = await getTenantChargeDetail("soc-1", "building-1", 2024);
    expect(result.data?.[0]).toMatchObject({ totalProvisions: 900, totalChargesAllocated: 1100, balance: 200 });
  });

  it("A143 — période finalisée (900 € de provisions, 1 050 € de charges, 150 € dus) : provisions, charges et solde viennent tous du décompte", async () => {
    prismaMock.lease.findMany.mockResolvedValue([mockLease("l1", "Jean", "Dupont", "A01", 100)] as never);
    prismaMock.chargeRegularization.findMany.mockResolvedValue([
      { leaseId: "l1", fiscalYear: 2024, totalCharges: 1050, totalProvisions: 900, balance: 150, isFinalized: true },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue(monthlyCalls("l1", 100) as never);

    const result = await getTenantChargeDetail("soc-1", "building-1", 2024);
    const row = result.data?.[0];
    expect(row).toMatchObject({ totalProvisions: 900, totalChargesAllocated: 1050, balance: 150, regularizationIsFinalized: true });
    expect(row!.totalChargesAllocated - row!.totalProvisions).toBe(row!.balance);
  });

  it("A98 — sans décompte finalisé : provisions réellement appelées (9 appels de 100 €), solde du décompte provisoire recalculé", async () => {
    prismaMock.lease.findMany.mockResolvedValue([mockLease("l1", "Jean", "Dupont", "A01", 100)] as never);
    prismaMock.chargeRegularization.findMany.mockResolvedValue([
      { leaseId: "l1", fiscalYear: 2024, totalCharges: 1100, totalProvisions: 1200, balance: -100, isFinalized: false },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue(monthlyCalls("l1", 100, 9) as never);

    const result = await getTenantChargeDetail("soc-1", "building-1", 2024);
    expect(result.data?.[0]).toMatchObject({ totalProvisions: 900, totalChargesAllocated: 1100, balance: 200 });
  });

  it("A142 — bail résilié le 30/06/2025, provision restée active : absent du détail 2026", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { ...mockLease("l1", "Jean", "Dupont", "A01", 100), status: "RESILIE", exitDate: new Date(2025, 5, 30) },
    ] as never);
    prismaMock.chargeRegularization.findMany.mockResolvedValue([]);
    prismaMock.invoice.findMany.mockResolvedValue(monthlyCalls("l1", 100, 12, 2026) as never);

    const result = await getTenantChargeDetail("soc-1", "building-1", 2026);
    expect(result.data).toEqual([]);
  });
});
