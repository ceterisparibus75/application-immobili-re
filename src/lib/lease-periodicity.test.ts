import { describe, expect, it } from "vitest";
import {
  amountForMonths,
  annualAmount,
  isRentDueInMonth,
  monthlyEquivalent,
  monthsPerPeriod,
  periodsInMonths,
  periodsPerYear,
} from "@/lib/lease-periodicity";

describe("lease-periodicity — règle unique de périodicité du loyer", () => {
  it("nombre de mois par échéance et d'échéances par an", () => {
    expect(monthsPerPeriod("MENSUEL")).toBe(1);
    expect(monthsPerPeriod("TRIMESTRIEL")).toBe(3);
    expect(monthsPerPeriod("SEMESTRIEL")).toBe(6);
    expect(monthsPerPeriod("ANNUEL")).toBe(12);
    expect(periodsPerYear("TRIMESTRIEL")).toBe(4);
    expect(periodsPerYear("SEMESTRIEL")).toBe(2);
    expect(periodsPerYear("ANNUEL")).toBe(1);
  });

  it("périodicité absente ou inconnue : mensuelle", () => {
    expect(monthsPerPeriod(null)).toBe(1);
    expect(monthsPerPeriod(undefined)).toBe(1);
    expect(monthsPerPeriod("HEBDOMADAIRE")).toBe(1);
    expect(periodsPerYear("INCONNU")).toBe(12);
  });

  it("un bail trimestriel de 3 000 € rapporte 12 000 € par an, soit 1 000 € par mois", () => {
    expect(annualAmount(3000, "TRIMESTRIEL")).toBe(12000);
    expect(monthlyEquivalent(3000, "TRIMESTRIEL")).toBe(1000);
    expect(monthlyEquivalent(6000, "SEMESTRIEL")).toBe(1000);
    expect(monthlyEquivalent(12000, "ANNUEL")).toBe(1000);
    expect(monthlyEquivalent(1000, "MENSUEL")).toBe(1000);
  });

  it("montant dû sur une durée en mois", () => {
    expect(amountForMonths(3000, "TRIMESTRIEL", 3)).toBe(3000);
    expect(amountForMonths(3000, "TRIMESTRIEL", 12)).toBe(12000);
    expect(amountForMonths(1000, "MENSUEL", 3)).toBe(3000);
    expect(periodsInMonths(1, "TRIMESTRIEL")).toBeCloseTo(1 / 3);
  });

  it("mois d'échéance calés sur la facturation (trimestres et semestres civils, ancrage annuel)", () => {
    const due = (lease: { paymentFrequency: string; billingAnchorMonth?: number | null }) =>
      Array.from({ length: 12 }, (_, m) => m).filter((m) => isRentDueInMonth(lease, m));
    expect(due({ paymentFrequency: "MENSUEL" })).toHaveLength(12);
    expect(due({ paymentFrequency: "TRIMESTRIEL" })).toEqual([0, 3, 6, 9]);
    expect(due({ paymentFrequency: "SEMESTRIEL" })).toEqual([0, 6]);
    expect(due({ paymentFrequency: "ANNUEL" })).toEqual([0]);
    expect(due({ paymentFrequency: "ANNUEL", billingAnchorMonth: 7 })).toEqual([6]);
    expect(due({ paymentFrequency: "ANNUEL", billingAnchorMonth: 13 })).toEqual([0]);
  });
});
