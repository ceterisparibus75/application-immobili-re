import { describe, it, expect } from "vitest";
import { splitManagementReport } from "./management-report-split";

const amounts = { grossRent: 1200, chargesAmount: 100, feeAmountHT: 120, feeAmountTTC: 144, netTransfer: 1056 };
const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

describe("splitManagementReport", () => {
  it("une seule part, montants et dates inchangés, sans changement de titulaire", () => {
    const start = new Date("2025-01-01");
    const end = new Date("2025-01-31");
    const parts = splitManagementReport({ tenantId: "a", tenantHistories: [] }, start, end, amounts);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ ...amounts, tenantId: "a", start, end, days: 31, totalDays: 31 });
  });

  it("deux titulaires : prorata des jours de Paris, sommes exactes au centime", () => {
    const lease = {
      tenantId: "b",
      tenantHistories: [
        { tenantId: "a", startDate: new Date("2024-01-01"), endDate: new Date("2025-01-16") },
        { tenantId: "b", startDate: new Date("2025-01-16"), endDate: null },
      ],
    };
    const parts = splitManagementReport(lease, new Date("2025-01-01"), new Date("2025-01-31"), amounts);
    expect(parts.map((p) => [p.tenantId, p.days, p.totalDays])).toEqual([["a", 15, 31], ["b", 16, 31]]);
    expect(parts[0]!.start).toEqual(new Date("2025-01-01"));
    expect(parts[0]!.end).toEqual(new Date("2025-01-15"));
    expect(parts[1]!.start).toEqual(new Date("2025-01-16"));
    expect(parts[1]!.end).toEqual(new Date("2025-01-31"));
    for (const key of ["grossRent", "chargesAmount", "feeAmountHT", "feeAmountTTC", "netTransfer"] as const) {
      expect(sum(parts.map((p) => p[key] ?? 0))).toBe(amounts[key]);
    }
    expect(parts.map((p) => p.netTransfer)).toEqual([510.97, 545.03]);
  });

  it("virement négatif réparti avec son signe", () => {
    const lease = {
      tenantId: "b",
      tenantHistories: [
        { tenantId: "a", startDate: new Date("2024-01-01"), endDate: new Date("2025-01-16") },
        { tenantId: "b", startDate: new Date("2025-01-16"), endDate: null },
      ],
    };
    const parts = splitManagementReport(lease, new Date("2025-01-01"), new Date("2025-01-31"), {
      ...amounts,
      chargesAmount: null,
      netTransfer: -31,
    });
    expect(parts.map((p) => p.netTransfer)).toEqual([-15, -16]);
    expect(parts.every((p) => p.chargesAmount === null)).toBe(true);
  });

  it("titulaire qui revient (A, B puis A) : une part par segment, période exacte, total au centime", () => {
    const lease = {
      tenantId: "a",
      tenantHistories: [
        { tenantId: "a", startDate: new Date("2024-01-01"), endDate: new Date("2025-01-11") },
        { tenantId: "b", startDate: new Date("2025-01-11"), endDate: new Date("2025-01-21") },
        { tenantId: "a", startDate: new Date("2025-01-21"), endDate: null },
      ],
    };
    const odd = { grossRent: 1000.01, chargesAmount: 33.33, feeAmountHT: 100, feeAmountTTC: 120.01, netTransfer: 913.33 };
    const parts = splitManagementReport(lease, new Date("2025-01-01"), new Date("2025-01-31"), odd);
    expect(parts.map((p) => [p.tenantId, p.days, p.totalDays])).toEqual([["a", 10, 31], ["b", 10, 31], ["a", 11, 31]]);
    expect(parts.map((p) => [p.start, p.end])).toEqual([
      [new Date("2025-01-01"), new Date("2025-01-10")],
      [new Date("2025-01-11"), new Date("2025-01-20")],
      [new Date("2025-01-21"), new Date("2025-01-31")],
    ]);
    for (const key of ["grossRent", "chargesAmount", "feeAmountHT", "feeAmountTTC", "netTransfer"] as const) {
      expect(sum(parts.map((p) => p[key] ?? 0))).toBe(odd[key]);
    }
    // Prorata au centime : 10/31, 10/31, le dernier segment absorbe l'écart.
    expect(parts.map((p) => p.grossRent)).toEqual([322.58, 322.58, 354.85]);
  });
});
