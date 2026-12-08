import { describe, expect, it, vi } from "vitest";
import { isBulkValidatable, runSequentialValidation, summarizeBulkValidation } from "./revision-bulk-validation";

const items = [
  { revisionId: "r1", leaseId: "l1", tenantName: "A" },
  { revisionId: "r2", leaseId: "l2", tenantName: "B" },
  { revisionId: "r3", leaseId: "l3", tenantName: "C" },
];

describe("isBulkValidatable", () => {
  it("n'accepte que les propositions en attente non obsolètes", () => {
    expect(isBulkValidatable({ leaseId: "l", tenantName: "A", pending: null })).toBe(false);
    expect(isBulkValidatable({ leaseId: "l", tenantName: "A", pending: { id: "r", newRentHT: 1, isStale: true } })).toBe(false);
    expect(isBulkValidatable({ leaseId: "l", tenantName: "A", pending: { id: "r", newRentHT: 1, isStale: false } })).toBe(true);
  });
});

describe("runSequentialValidation", () => {
  it("valide une par une, continue après un échec et mesure l'impact", async () => {
    const order: string[] = [];
    const validate = vi.fn(async (id: string) => {
      order.push(`v:${id}`);
      if (id === "r2") return { success: false, error: "Le loyer du bail a changé" };
      if (id === "r3") throw new Error("réseau");
      return { success: true, data: { newRentHT: 1030, effectiveDate: "2027-01-01T00:00:00.000Z" } };
    });
    const impact = vi.fn(async (id: string) => {
      order.push(`i:${id}`);
      return { success: true, data: { recalculable: [1, 2], validatedUnsent: [], toRegularize: [1] } };
    });
    const progress = vi.fn();

    const results = await runSequentialValidation(items, { validate, impact, onProgress: progress });

    expect(order).toEqual(["v:r1", "i:r1", "v:r2", "v:r3"]);
    expect(results.map((r) => r.ok)).toEqual([true, false, false]);
    expect(results[0].impact).toEqual({ recalculable: 2, validatedUnsent: 0, toRegularize: 1 });
    expect(results[1].error).toBe("Le loyer du bail a changé");
    expect(results[2].error).toBe("réseau");
    expect(progress).toHaveBeenLastCalledWith(3, 3);

    expect(summarizeBulkValidation(results)).toEqual({
      succeeded: 1,
      failed: 2,
      drafts: 2,
      issuedInvoices: 1,
      leasesWithImpact: ["l1"],
    });
  });

  it("une erreur de mesure d'impact n'annule pas la validation", async () => {
    const results = await runSequentialValidation([items[0]], {
      validate: async () => ({ success: true, data: { newRentHT: 1, effectiveDate: "x" } }),
      impact: async () => {
        throw new Error("boom");
      },
    });
    expect(results[0].ok).toBe(true);
    expect(results[0].impact).toBeNull();
    expect(summarizeBulkValidation(results)).toMatchObject({ succeeded: 1, drafts: 0, leasesWithImpact: [] });
  });

  it("validation sans données → échec explicite", async () => {
    const results = await runSequentialValidation([items[0]], {
      validate: async () => ({ success: false }),
      impact: async () => ({ success: false }),
    });
    expect(results[0]).toMatchObject({ ok: false, error: "Validation refusée" });
  });
});
