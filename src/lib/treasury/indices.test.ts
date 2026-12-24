import { describe, it, expect } from "vitest";
import { reset, parseFeed, refresh } from "./indices";
import { policySchema, series, type Policy } from "./index-policy";
import { advanceBalance, termsSchema, type Terms } from "./advance";

const daily: Policy = { series: "ESTR", lag: 0, cadence: "daily", maxJumpBps: 25 };
const policy: Policy = { series: "EUR3", cadence: "quarterly", lag: 2, maxJumpBps: 50 };
const terms: Terms = {
  rateBps: 100,
  basis: 365,
  duration: 365,
  priority: "interest",
  afterDue: "continue",
  variable: { index: "Fictif", policy, fixings: [], floor: 50, cap: 300 },
};
const start = "2026-01-21",
  day = "2026-04-04",
  now = new Date(day);
const feed = new Map([
  ["2025-11", "2.5555000"],
  ["2026-02", "2.31"],
]);
describe("Révisions contractuelles", () => {
  it("distingue échéance de l’indice, décalage et cadence", () => {
    expect(reset(policy, start)).toEqual({ period: "2025-11", until: "2026-04-01" });
    expect(policySchema.safeParse({ ...policy, cadence: "daily" }).success).toBe(false);
    expect(policySchema.safeParse({ ...policy, lag: 0 }).success).toBe(false);
    expect(policySchema.safeParse({ ...daily, lag: 1 }).success).toBe(false);
    expect(termsSchema.safeParse({ ...terms, sync: {} }).success).toBe(false);
  });
  it.each([
    ["2026-04-03", "2026-04-01"],
    ["2026-04-06", "2026-04-01"],
    ["2026-04-07", "2026-04-02"],
    ["2026-01-01", "2025-12-30"],
    ["2026-03-08", "2026-03-05"],
  ])("€STR publié au %s", (date, period) => expect(reset(daily, date).period).toBe(period));
  it("applique les bornes, garde la précision publiée et résiste au rejeu", () => {
    const saved = refresh(terms, start, day, now, feed);
    expect(saved.variable?.fixings.map((f) => f.milli)).toEqual([2556, 2310]);
    expect(saved.sync?.observations[start].raw).toBe("2.5555000");
    expect(refresh(saved, start, day, now, feed)).toEqual(saved);
    expect(advanceBalance(100000, start, day, saved, []).periods.map((p) => p.rateMilli)).toEqual([
      3000, 3000,
    ]);
  });
  it("bloque une variation excessive et ne substitue aucune valeur", () => {
    const saved = refresh(
      terms,
      start,
      day,
      now,
      new Map([
        ["2025-11", "-0.2345"],
        ["2026-02", "3"],
      ]),
    );
    expect(saved.sync?.issue).toContain("50 pb");
    expect(saved.variable?.fixings.map((f) => f.milli)).toEqual([-235]);
    expect(refresh(terms, start, day, now, new Map()).sync?.issue).toContain("2025-11");
    expect(refresh(terms, start, day, now, null).variable?.fixings).toEqual([]);
  });
  it("respecte les confirmations manuelles et la fin des intérêts", () => {
    const manual = { from: "2026-02-01", until: "2026-03-01", milli: 2500 };
    const saved = refresh(
      { ...terms, afterDue: "stop", duration: 60, variable: { ...terms.variable!, fixings: [manual] } },
      start,
      day,
      now,
      feed,
    );
    expect(saved.variable?.fixings).toEqual([
      { from: start, until: manual.from, milli: 2556 },
      manual,
      { from: manual.until, until: "2026-04-01", milli: 2556 },
    ]);
  });
  const header = "KEY,TIME_PERIOD,OBS_VALUE,UNIT_MEASURE,UNIT_MULT,OBS_STATUS\n";
  const row = series.ESTR[1] + ",2026-03-20,1.234,PC,0,A";
  it("valide la série et rejette dates impossibles, doublons, unités et statuts douteux", () => {
    expect(parseFeed("ESTR", header + row).size).toBe(1);
    for (const invalid of [
      row + "\n" + row,
      row.replace("PC", "EUR"),
      row.replace("1.234", ""),
      row.replace("03-20", "02-30"),
      row.slice(0, -1) + "P",
      "X" + row,
    ])
      expect(() => parseFeed("ESTR", header + invalid)).toThrow();
  });
});
