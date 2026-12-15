// Dates comptables Europe/Paris, processus en UTC (configuration de production).
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const previousTz = process.env.TZ;
process.env.TZ = "UTC";

import {
  calendarYearDateRange,
  dateInputEndExclusive,
  dateInputStart,
  fiscalYearCoversDateWhere,
  fiscalYearDateRange,
  formatAccountingDate,
  formatFecDate,
  isDateInFiscalYear,
  parisMidnight,
  startOfNextAccountingDay,
  toAccountingDateKey,
} from "./accounting-dates";

beforeAll(() => {
  process.env.TZ = "UTC";
});
afterAll(() => {
  process.env.TZ = previousTz;
});

describe("parisMidnight", () => {
  it("hiver (UTC+1) et été (UTC+2)", () => {
    expect(parisMidnight(2026, 1, 1).toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(parisMidnight(2026, 4, 1).toISOString()).toBe("2026-03-31T22:00:00.000Z");
  });

  it("jours de changement d'heure", () => {
    expect(parisMidnight(2026, 3, 29).toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(parisMidnight(2026, 3, 30).toISOString()).toBe("2026-03-29T22:00:00.000Z");
    expect(parisMidnight(2026, 10, 25).toISOString()).toBe("2026-10-24T22:00:00.000Z");
    expect(parisMidnight(2026, 10, 26).toISOString()).toBe("2026-10-25T23:00:00.000Z");
  });

  it("normalise les débordements de jour", () => {
    expect(parisMidnight(2026, 12, 32).toISOString()).toBe("2026-12-31T23:00:00.000Z");
  });
});

describe("formatage", () => {
  it("minuit Paris et minuit UTC donnent le même jour comptable", () => {
    for (const instant of [new Date("2026-03-31T22:00:00Z"), new Date("2026-04-01T00:00:00Z")]) {
      expect(formatAccountingDate(instant)).toBe("01/04/2026");
      expect(formatFecDate(instant)).toBe("20260401");
      expect(toAccountingDateKey(instant)).toBe("2026-04-01");
    }
  });

  it("valeur illisible : chaîne vide", () => {
    expect(formatAccountingDate("pas une date")).toBe("");
    expect(formatFecDate(new Date(Number.NaN))).toBe("");
  });
});

describe("bornes", () => {
  it("exercice clos le 31/12 à minuit : fin exclusive au 01/01 00:00 Paris", () => {
    const range = fiscalYearDateRange({
      startDate: new Date("2026-01-01T00:00:00Z"),
      endDate: new Date("2026-12-31T00:00:00Z"),
    });
    expect(range.gte.toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(range.lt.toISOString()).toBe("2026-12-31T23:00:00.000Z");
  });

  it("année civile en jours Paris", () => {
    const range = calendarYearDateRange(2026);
    expect(range.gte.toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(range.lt.toISOString()).toBe("2026-12-31T23:00:00.000Z");
  });

  it("filtres saisis AAAA-MM-JJ", () => {
    expect(dateInputStart("2026-07-14")?.toISOString()).toBe("2026-07-13T22:00:00.000Z");
    expect(dateInputEndExclusive("2026-07-14")?.toISOString()).toBe("2026-07-14T22:00:00.000Z");
    expect(dateInputStart("n'importe quoi")).toBeNull();
  });

  it("exercice couvrant une date : jour de clôture inclus", () => {
    const noon = new Date("2026-12-31T12:00:00Z");
    expect(fiscalYearCoversDateWhere(noon)).toEqual({
      startDate: { lt: startOfNextAccountingDay(noon) },
      endDate: { gte: new Date("2026-12-30T23:00:00.000Z") },
    });
    const fy = { startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2026-12-31T00:00:00Z") };
    expect(isDateInFiscalYear(noon, fy)).toBe(true);
    expect(isDateInFiscalYear(new Date("2025-12-31T23:00:00Z"), fy)).toBe(true); // 01/01 00:00 Paris
    expect(isDateInFiscalYear(new Date("2025-12-31T22:59:59Z"), fy)).toBe(false);
  });
});
