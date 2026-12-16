import { describe, expect, it } from "vitest";
import { portalRentSummary } from "./portal-rent";

const NOW = new Date("2026-12-17T10:00:00.000Z");

describe("portalRentSummary (A218)", () => {
  it("bail trimestriel à 3 000 € avec un avenant futur à 3 600 € : 3 000 € par trimestre, soit 1 000 € par mois", () => {
    const summary = portalRentSummary(
      {
        currentRentHT: 3600,
        paymentFrequency: "TRIMESTRIEL",
        rentRevisions: [],
        amendments: [{ effectiveDate: new Date("2027-04-01"), previousRentHT: 3000, newRentHT: 3600 }],
      },
      NOW,
    );
    expect(summary).toEqual({ rentPerPeriod: 3000, periodLabel: "trimestre", monthlyRent: 1000, isMonthly: false });
  });

  it("l'avenant s'applique à partir de sa date d'effet", () => {
    const summary = portalRentSummary(
      {
        currentRentHT: 3600,
        paymentFrequency: "TRIMESTRIEL",
        amendments: [{ effectiveDate: new Date("2027-04-01"), previousRentHT: 3000, newRentHT: 3600 }],
      },
      new Date("2027-04-02T00:00:00.000Z"),
    );
    expect(summary.rentPerPeriod).toBe(3600);
    expect(summary.monthlyRent).toBe(1200);
  });

  it("révision validée à effet futur : loyer précédent jusqu'à la date d'effet", () => {
    const summary = portalRentSummary(
      {
        currentRentHT: 1050,
        paymentFrequency: "MENSUEL",
        rentRevisions: [{ effectiveDate: new Date("2027-01-01"), previousRentHT: 1000, newRentHT: 1050 }],
      },
      NOW,
    );
    expect(summary).toEqual({ rentPerPeriod: 1000, periodLabel: "mois", monthlyRent: 1000, isMonthly: true });
  });

  it("périodicités semestrielle, annuelle et absente", () => {
    expect(portalRentSummary({ currentRentHT: 6000, paymentFrequency: "SEMESTRIEL" }, NOW)).toMatchObject({
      periodLabel: "semestre",
      monthlyRent: 1000,
    });
    expect(portalRentSummary({ currentRentHT: 12000, paymentFrequency: "ANNUEL" }, NOW)).toMatchObject({
      periodLabel: "an",
      monthlyRent: 1000,
    });
    expect(portalRentSummary({ currentRentHT: 800, paymentFrequency: null }, NOW)).toMatchObject({
      periodLabel: "mois",
      monthlyRent: 800,
      isMonthly: true,
    });
  });
});
