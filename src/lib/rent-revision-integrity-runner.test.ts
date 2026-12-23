import { beforeEach, describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { runRevisionIntegrityChecks } from "./rent-revision-integrity-runner";

const d = (y: number, m: number, day = 1) => new Date(y, m - 1, day);
const NOW = d(2026, 12, 8);

function lease(overrides: Record<string, unknown> = {}) {
  return {
    id: "lease-1", startDate:d(2023,1),
    currentRentHT: 1040,
    indexType: "ILC",
    baseIndexValue: 104,
    baseIndexQuarter: "T1 2024",
    initialIndexValue: 100,
    initialIndexQuarter: "T1 2023",
    revisionFrequency: 12,
    lastRevisionCheckError: null,
    rentRevisions: [
      {
        status: "VALIDEE",
        effectiveDate: d(2024, 7),
        scheduledDate: d(2024, 7),
        previousRentHT: 1000,
        newRentHT: 1040,
        newIndexValue: 104,
        formula: "[T1 2024]",
        referenceQuarter: 1,
        referenceYear: 2024,
        validatedAt: d(2024, 7, 2),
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
  ] as never);
  prismaMock.lease.update.mockResolvedValue({} as never);
});

describe("runRevisionIntegrityChecks", () => {
  it("mémorise les anomalies sur une ligne INTEGRITY sans écraser le motif de blocage", async () => {
    prismaMock.lease.findMany.mockResolvedValueOnce([
      lease({ id: "ok" }),
      lease({ id: "ko", currentRentHT: 990, lastRevisionCheckError: "INDEX_NOT_PUBLISHED: attente" }),
    ] as never);

    const result = await runRevisionIntegrityChecks({ now: NOW });

    expect(result).toEqual({ checked: 2, withIssues: 1, issues: 1, errors: [] });
    expect(prismaMock.lease.update).toHaveBeenCalledTimes(1);
    const call = prismaMock.lease.update.mock.calls[0][0];
    expect(call.where).toEqual({ id: "ko" });
    expect(call.data.lastRevisionCheckError).toMatch(/^INDEX_NOT_PUBLISHED: attente\nINTEGRITY: Loyer actuel 990\.00/);
    // Indices lus une seule fois (cache partagé)
    expect(prismaMock.inseeIndex.findMany).toHaveBeenCalledTimes(1);
  });

  it("signale un ancien loyer même avec un avoir et un palier créé par la révision", async () => {
    prismaMock.lease.findMany.mockResolvedValueOnce([lease({
      societyId: "s", paymentFrequency: "MENSUEL",
      rentSteps: [{ startDate: d(2024, 7), rentHT: 1040 }],
      invoices: [{ societyId: "s", periodStart: d(2026, 9), periodEnd: d(2026, 9, 30),
        lines: [{ label:"Loyer",totalHT: 1000 }], creditNotes: [{ id: "avoir" }] }],
    })] as never);
    const result = await runRevisionIntegrityChecks({ now: NOW });
    expect(result.errors).toEqual([]);
    expect(prismaMock.lease.update.mock.calls[0][0].data.lastRevisionCheckError).toMatch(/2026-09.*avoir/);
  });

  it("efface une anomalie corrigée", async () => {
    prismaMock.lease.findMany.mockResolvedValueOnce([lease({ lastRevisionCheckError: "INTEGRITY: ancienne anomalie" })] as never);
    await runRevisionIntegrityChecks({ now: NOW });
    expect(prismaMock.lease.update.mock.calls[0][0].data.lastRevisionCheckError).toBeNull();
  });

  it("parcourt les baux par lots et isole les erreurs", async () => {
    const batch = Array.from({ length: 200 }, (_, i) => lease({ id: `l-${String(i).padStart(3, "0")}` }));
    prismaMock.lease.findMany.mockResolvedValueOnce(batch as never).mockResolvedValueOnce([lease({ id: "last", currentRentHT: 1 })] as never);
    prismaMock.lease.update.mockRejectedValueOnce(new Error("db down"));

    const result = await runRevisionIntegrityChecks({ now: NOW });

    expect(prismaMock.lease.findMany).toHaveBeenCalledTimes(2);
    expect(prismaMock.lease.findMany.mock.calls[1][0]).toMatchObject({ skip: 1, cursor: { id: "l-199" } });
    expect(result.checked).toBe(201);
    expect(result.errors).toEqual(["Bail last : db down"]);
  });
});
