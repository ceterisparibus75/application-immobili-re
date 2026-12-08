import { beforeEach, describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { loadIndexationDashboard } from "./indexation-dashboard";

const d = (y: number, m: number, day = 1) => new Date(y, m - 1, day);
const NOW = d(2026, 12, 8);

function lease(overrides: Record<string, unknown> = {}) {
  return {
    id: "lease-1",
    societyId: "society-1",
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    indexationRegime: null,
    indexType: "ILC",
    baseIndexValue: 104,
    baseIndexQuarter: "T1 2024",
    initialIndexValue: 100,
    initialIndexQuarter: "T1 2023",
    currentRentHT: 1040,
    baseRentHT: 1000,
    startDate: d(2023, 7, 1),
    entryDate: null,
    revisionFrequency: 12,
    revisionDateBasis: "DATE_SIGNATURE",
    revisionCustomMonth: null,
    revisionCustomDay: null,
    fixedAnnualIndexationRate: null,
    tenantIsSme: false,
    comparisonIndexMode: null,
    lastRevisionCheckAt: d(2026, 12, 1),
    lastRevisionCheckError: null,
    paymentFrequency: "MENSUEL",
    tenant: { entityType: "PERSONNE_MORALE", companyName: "ACME", firstName: null, lastName: null },
    lot: { number: "1", dpeClass: null, building: { name: "Immeuble A", postalCode: "75011", diagnostics: [] } },
    rentRevisions: [
      {
        id: "r1",
        status: "VALIDEE",
        scheduledDate: d(2024, 7, 1),
        effectiveDate: d(2024, 7, 1),
        previousRentHT: 1000,
        newRentHT: 1040,
        newIndexValue: 104,
        formula: "1000.00 × (104 [T1 2024] / 100) = 1040.00",
        notifiedAt: d(2024, 6, 15),
        createdAt: d(2024, 6, 1),
        referenceQuarter: 1,
        referenceYear: 2024,
        validatedAt: d(2024, 6, 20),
        rejectionReason: null,
      },
    ],
    amendments: [],
    rentSteps: [],
    ...overrides,
  };
}

beforeEach(() => {
  prismaMock.inseeIndex.findMany.mockResolvedValue([
    { quarter: 1, year: 2023, value: 100, releasedAt: null },
    { quarter: 1, year: 2024, value: 104, releasedAt: null },
    { quarter: 1, year: 2025, value: 106, releasedAt: null },
    { quarter: 1, year: 2026, value: 108, releasedAt: null },
  ] as never);
});

describe("loadIndexationDashboard", () => {
  it("calcule chaque ligne avec le service unique et un cache d'indices partagé", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      lease(),
      lease({
        id: "lease-2",
        lastRevisionCheckError: "BASE_QUARTER_MISSING: Trimestre absent\nINTEGRITY: Loyer actuel 1 ≠ 2",
        baseIndexQuarter: null,
        tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: "Jean", lastName: "Dupont" },
      }),
    ] as never);

    const data = await loadIndexationDashboard("society-1", { now: NOW });

    expect(prismaMock.lease.findMany.mock.calls[0][0]?.where).toMatchObject({ societyId: "society-1", status: "EN_COURS" });
    expect(prismaMock.inseeIndex.findMany).toHaveBeenCalledTimes(1);

    const acme = data.rows.find((r) => r.leaseId === "lease-1")!;
    expect(acme.canGenerate).toBe(true);
    expect(acme.estimatedNewRentHT).toBe(1080);
    expect(acme.referenceQuarter).toBe("T1 2026");
    expect(acme.regimeLabel).toBe("Échelle mobile");
    expect(acme.categories).toEqual(["TO_PREPARE"]);
    expect(acme.gap.theoreticalRentHT).toBe(1080);
    expect(acme.gap.gapAnnualHT).toBe(480);

    const dupont = data.rows.find((r) => r.leaseId === "lease-2")!;
    expect(dupont.tenantName).toBe("Jean Dupont");
    expect(dupont.blockReason?.code).toBe("BASE_QUARTER_MISSING");
    expect(dupont.checkError).toBe("BASE_QUARTER_MISSING: Trimestre absent");
    expect(dupont.categories).toEqual(expect.arrayContaining(["BLOCKED", "CHECK_ERROR", "INTEGRITY"]));

    expect(data.counts.TO_PREPARE).toBe(1);
    expect(data.counts.BLOCKED).toBe(1);
    expect(data.calendar.eventCount).toBeGreaterThan(0);
  });

  it("rappels d'indexation (information) : total par bail à partir des appels de loyer", async () => {
    prismaMock.lease.findMany.mockResolvedValue([lease()] as never);
    // Révision du 01/07/2025 (106 → 1060) non appliquée : août 2025 facturé 1040.
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        id: "inv-1",
        leaseId: "lease-1",
        invoiceNumber: "F-1",
        invoiceType: "APPEL_LOYER",
        status: "PAYE",
        periodStart: d(2025, 8, 1),
        periodEnd: d(2025, 8, 31),
        lines: [{ label: "Loyer Immeuble A – Lot 1 — août 2025", totalHT: 1040 }],
        creditNotes: [],
      },
    ] as never);

    const data = await loadIndexationDashboard("society-1", { now: NOW });
    expect(prismaMock.invoice.findMany.mock.calls[0][0]?.where).toMatchObject({
      societyId: "society-1",
      leaseId: { in: ["lease-1"] },
      invoiceType: "APPEL_LOYER",
    });
    expect(data.rows[0].arrears).toEqual({
      applicable: true,
      reason: null,
      totalUnderBilledHT: 20,
      totalOverBilledHT: 0,
      underBilledCount: 1,
      partial: false,
    });
  });

  it("rappels d'indexation : sans objet en loi 1989", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      lease({ leaseType: "HABITATION", indexType: "IRL", baseIndexQuarter: "T1 2024", initialIndexQuarter: "T1 2023" }),
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    const data = await loadIndexationDashboard("society-1", { now: NOW });
    expect(data.rows[0].arrears).toBeNull();
  });
});
