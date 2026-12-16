import { describe, expect, it } from "vitest";
import { buildLinearDepreciationSchedule, depreciationEntryDate, depreciationLinesInFiscalYearWhere } from "./fixed-assets";

describe("buildLinearDepreciationSchedule", () => {
  it("génère des dotations annuelles proratisées au mois de mise en service", () => {
    const schedule = buildLinearDepreciationSchedule({
      depreciableBase: 12000,
      serviceStartDate: new Date("2026-03-15T00:00:00.000Z"),
      durationMonths: 24,
    });

    expect(schedule).toHaveLength(3);
    expect(schedule.map((line) => ({ year: line.fiscalYear, amount: line.amount }))).toEqual([
      { year: 2026, amount: 5000 },
      { year: 2027, amount: 6000 },
      { year: 2028, amount: 1000 },
    ]);
    expect(schedule.at(-1)?.accumulatedAmount).toBe(12000);
    expect(schedule.at(-1)?.netBookValue).toBe(0);
  });

  it("déduit la valeur résiduelle de la base à amortir", () => {
    const schedule = buildLinearDepreciationSchedule({
      depreciableBase: 10000,
      residualValue: 1000,
      serviceStartDate: new Date("2026-01-01T00:00:00.000Z"),
      durationMonths: 12,
    });

    expect(schedule).toHaveLength(1);
    expect(schedule[0].amount).toBe(9000);
    expect(schedule[0].netBookValue).toBe(1000);
  });
});

describe("buildLinearDepreciationSchedule — arrondis en centimes (A120)", () => {
  it("1 005 € sur 600 mois mis en service en février 2026 : ni VNC ni dotation négative, somme exacte", () => {
    const schedule = buildLinearDepreciationSchedule({
      depreciableBase: 1005,
      serviceStartDate: new Date("2026-02-01T00:00:00.000Z"),
      durationMonths: 600,
    });

    // 600 mois de février 2026 à janvier 2076 inclus.
    expect(schedule[0].fiscalYear).toBe(2026);
    expect(schedule.at(-1)?.fiscalYear).toBe(2076);
    for (const line of schedule) {
      expect(line.amount).toBeGreaterThanOrEqual(0);
      expect(line.netBookValue).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(Math.round(line.amount * 100))).toBe(true);
    }
    const totalCents = schedule.reduce((sum, line) => sum + Math.round(line.amount * 100), 0);
    expect(totalCents).toBe(100500);
    expect(schedule.at(-1)?.accumulatedAmount).toBe(1005);
    expect(schedule.at(-1)?.netBookValue).toBe(0);
    // L'audit relevait une VNC de −1,32 € fin 2075 puis une dotation de −1,32 € en 2076.
    expect(schedule.find((line) => line.fiscalYear === 2075)?.netBookValue).toBeGreaterThan(0);
  });

  it("une dotation ne dépasse jamais la VNC restante (valeur résiduelle préservée)", () => {
    const schedule = buildLinearDepreciationSchedule({
      depreciableBase: 1000.01,
      residualValue: 0.02,
      serviceStartDate: new Date("2026-07-15T00:00:00.000Z"),
      durationMonths: 7,
    });
    const totalCents = schedule.reduce((sum, line) => sum + Math.round(line.amount * 100), 0);
    expect(totalCents).toBe(99999);
    expect(schedule.at(-1)?.netBookValue).toBe(0.02);
    for (const line of schedule) expect(line.netBookValue).toBeGreaterThanOrEqual(0.02);
  });
});

describe("depreciationEntryDate (A117)", () => {
  it("date la dotation au jour civil de fin de période", async () => {
    const { depreciationEntryDate } = await import("./fixed-assets");
    const { formatAccountingDate } = await import("./accounting-dates");
    const entryDate = depreciationEntryDate(new Date("2026-12-31T23:59:59.999Z"));
    expect(entryDate.toISOString()).toBe("2026-12-31T00:00:00.000Z");
    expect(formatAccountingDate(entryDate)).toBe("31/12/2026");
  });
});

describe("depreciationLinesInFiscalYearWhere (A365)", () => {
  const schedule = buildLinearDepreciationSchedule({
    depreciableBase: 12000,
    serviceStartDate: new Date("2026-01-01"),
    durationMonths: 24,
  });
  const inRange = (date: Date, where: ReturnType<typeof depreciationLinesInFiscalYearWhere>) =>
    date >= where.periodEnd.gte && date < where.periodEnd.lt;

  it("rattache la dotation civile 2026 à l'exercice décalé qui contient le 31/12/2026", () => {
    // Bornes stockées à minuit Paris (22:00/23:00 UTC la veille), comme une saisie.
    const shifted = { startDate: new Date("2026-06-30T22:00:00Z"), endDate: new Date("2027-06-29T22:00:00Z") };
    const previous = { startDate: new Date("2025-06-30T22:00:00Z"), endDate: new Date("2026-06-29T22:00:00Z") };
    expect(inRange(schedule[0].periodEnd, depreciationLinesInFiscalYearWhere(shifted))).toBe(true);
    expect(inRange(schedule[0].periodEnd, depreciationLinesInFiscalYearWhere(previous))).toBe(false);
  });

  it("même jour que la date d'écriture de la génération (fin de période, 23:59:59.999 UTC)", () => {
    const calendar = { startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2026-12-31T00:00:00Z") };
    const next = { startDate: new Date("2027-01-01T00:00:00Z"), endDate: new Date("2027-12-31T00:00:00Z") };
    expect(depreciationEntryDate(schedule[0].periodEnd).toISOString().slice(0, 10)).toBe("2026-12-31");
    expect(inRange(schedule[0].periodEnd, depreciationLinesInFiscalYearWhere(calendar))).toBe(true);
    expect(inRange(schedule[0].periodEnd, depreciationLinesInFiscalYearWhere(next))).toBe(false);
    expect(inRange(schedule[1].periodEnd, depreciationLinesInFiscalYearWhere(next))).toBe(true);
  });
});
