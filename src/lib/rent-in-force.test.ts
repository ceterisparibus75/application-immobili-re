import { describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { loadFutureValidatedRevisions, rentInForce } from "./rent-in-force";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

describe("rentInForce", () => {
  const lease = {
    currentRentHT: 1100,
    rentRevisions: [
      { effectiveDate: d(2025, 1, 1), previousRentHT: 1000, newRentHT: 1050 },
      { effectiveDate: d(2027, 1, 1), previousRentHT: 1050, newRentHT: 1100 },
    ],
  };

  it("révision validée en avance : l'ancien loyer reste en vigueur jusqu'à la date d'effet", () => {
    expect(rentInForce(lease, d(2026, 12, 8))).toBe(1050);
    expect(rentInForce(lease, d(2027, 1, 1))).toBe(1100);
    expect(rentInForce(lease, d(2024, 6, 1))).toBe(1000);
  });

  it("sans révisions : currentRentHT", () => {
    expect(rentInForce({ currentRentHT: 900 }, d(2026, 1, 1))).toBe(900);
    expect(rentInForce({ currentRentHT: 900, rentRevisions: null }, d(2026, 1, 1))).toBe(900);
  });
});

describe("loadFutureValidatedRevisions", () => {
  it("regroupe par bail les révisions validées à effet futur, scopées par société", async () => {
    prismaMock.rentRevision.findMany.mockResolvedValue([
      { leaseId: "l1", effectiveDate: d(2027, 1, 1), previousRentHT: 1000, newRentHT: 1050 },
      { leaseId: "l1", effectiveDate: d(2028, 1, 1), previousRentHT: 1050, newRentHT: 1100 },
      { leaseId: "l2", effectiveDate: d(2027, 3, 1), previousRentHT: 500, newRentHT: 510 },
    ] as never);
    const now = d(2026, 12, 8);
    const map = await loadFutureValidatedRevisions("soc-1", now, ["l1", "l2"]);
    expect(map.get("l1")).toHaveLength(2);
    expect(map.get("l2")).toEqual([{ effectiveDate: d(2027, 3, 1), previousRentHT: 500, newRentHT: 510 }]);
    expect(prismaMock.rentRevision.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isValidated: true, effectiveDate: { gt: now }, lease: { societyId: "soc-1" }, leaseId: { in: ["l1", "l2"] } },
      }),
    );
    expect(rentInForce({ currentRentHT: 1100, rentRevisions: map.get("l1") }, now)).toBe(1000);
  });
});
