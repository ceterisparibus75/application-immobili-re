import { describe, expect, it } from "vitest";
import { dataroomReportWindow, nextMonthlyReportCoverage, previousParisMonth } from "./dataroom-report-window";
import { parisMonthStart } from "./paris-date";

describe("parisMonthStart", () => {
  it("minuit à Paris le 1er du mois, heure d'hiver et d'été, débordement d'année", () => {
    expect(parisMonthStart(2026, 1).toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(parisMonthStart(2026, 4).toISOString()).toBe("2026-03-31T22:00:00.000Z");
    expect(parisMonthStart(2026, 0).toISOString()).toBe("2025-11-30T23:00:00.000Z");
    expect(parisMonthStart(2026, 13).toISOString()).toBe("2026-12-31T23:00:00.000Z");
  });
});

describe("dataroomReportWindow (A448 : mensuel = mois civil précédent)", () => {
  it("rapport du 1er février : tout le mois de janvier, du 1er au 31", () => {
    const window = dataroomReportWindow("MONTHLY", new Date("2026-02-01T08:00:00.000Z"));
    expect(window.since.toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(window.until?.toISOString()).toBe("2026-01-31T23:00:00.000Z");
    expect(window.label).toBe("le mois de janvier 2026 (du 1er au 31)");
  });

  it("rapport repris en retard le 3 mars : toujours février, du 1er au 28", () => {
    const window = dataroomReportWindow("MONTHLY", new Date("2026-03-03T08:00:00.000Z"));
    expect(window.label).toBe("le mois de février 2026 (du 1er au 28)");
    expect(window.until?.toISOString()).toBe("2026-02-28T23:00:00.000Z");
  });

  it("le 1er à 0 h 30 à Paris (encore le mois précédent en UTC) : mois précédent de Paris", () => {
    const { monthLabel } = previousParisMonth(new Date("2026-06-30T22:30:00.000Z"));
    expect(monthLabel).toBe("juin 2026");
  });

  it("quotidien et hebdomadaire restent glissants", () => {
    const now = new Date("2026-12-16T08:00:00.000Z");
    expect(dataroomReportWindow("DAILY", now)).toEqual({ since: new Date("2026-12-15T08:00:00.000Z"), label: "les dernières 24 heures" });
    expect(dataroomReportWindow("WEEKLY", now)).toEqual({ since: new Date("2026-12-09T08:00:00.000Z"), label: "les 7 derniers jours" });
  });

  it("réglage : mois couvert par le prochain rapport mensuel", () => {
    const now = new Date("2026-12-16T08:00:00.000Z");
    expect(nextMonthlyReportCoverage(now)).toBe("novembre 2026");
    expect(nextMonthlyReportCoverage(now, "M:2026-11")).toBe("novembre 2026");
    expect(nextMonthlyReportCoverage(now, "M:2026-12")).toBe("décembre 2026");
  });
});
