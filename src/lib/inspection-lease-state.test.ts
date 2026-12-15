import { describe, expect, it } from "vitest";
import { holderAt, primaryLotIdAt } from "./inspection-lease-state";

const d = (s: string) => new Date(s);

describe("titulaire et lot à la date d'un état des lieux (A125)", () => {
  const periods = [
    { startDate: d("2024-07-01"), endDate: d("2025-06-01"), tenant: "A" },
    { startDate: d("2025-06-01"), endDate: null, tenant: "B" },
  ];

  it("retrouve le titulaire du jour (début inclus, fin exclue)", () => {
    expect(holderAt(periods, d("2025-01-01"), "B")).toBe("A");
    expect(holderAt(periods, d("2025-06-01"), "B")).toBe("B");
    expect(holderAt(periods, d("2024-06-15"), "B")).toBe("A"); // avant la prise d'effet
    expect(holderAt([], d("2025-01-01"), "B")).toBe("B"); // sans historique
  });

  it("défait les changements de lot principal postérieurs à l'état des lieux", () => {
    const amendments = [
      { effectiveDate: d("2025-03-01"), otherChanges: { previousPrimaryLot: "lot-1", newPrimaryLot: "lot-2" } },
      { effectiveDate: d("2025-09-01"), otherChanges: { previousPrimaryLot: "lot-2", newPrimaryLot: "lot-3" } },
      { effectiveDate: d("2025-10-01"), otherChanges: { lotAdded: "lot-9" } },
    ];
    expect(primaryLotIdAt("lot-3", amendments, d("2025-01-01"))).toBe("lot-1");
    expect(primaryLotIdAt("lot-3", amendments, d("2025-05-01"))).toBe("lot-2");
    expect(primaryLotIdAt("lot-3", amendments, d("2025-09-01"))).toBe("lot-3");
    expect(primaryLotIdAt("lot-3", [], d("2025-01-01"))).toBe("lot-3");
  });
});
