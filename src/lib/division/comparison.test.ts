/// @vitest-environment node
import { expect, it } from "vitest";
import { initial, build } from "./draft";
import { appendVersion, type Version } from "./model";
import { compareDates, firstYear } from "./comparison";

const scope = { society: "A", building: "atelier", today: "2027-01-01" };
const draft = initial(scope, true);
const split = build(scope, draft);
const joined = build(scope, { ...draft, start: "2028-01-01", mode: "joined", rateA: "90", works: "10000" });
const steps = appendVersion(scope, appendVersion(scope, [], split), joined);
const at = (day: string, history: Version[] = steps) => compareDates(scope, history, "2026-01-01", day)[1];

it.each([
  ["2026-12-31", null, null, null],
  ["2027-01-01", "Division", 50000, 7000000],
  ["2027-03-31", "Division", 50000, 7000000],
  ["2027-06-30", "Division", 50000, 7000000],
  ["2027-07-01", "Division", 0, 12500000],
  ["2027-12-31", "Division", 0, 12500000],
  ["2028-01-01", "Réunion", 0, 10800000],
  ["2028-02-29", "Réunion", 0, 10800000],
  ["2030-01-01", "Réunion", 0, 10800000],
] as const)("restitue la seule étape applicable au %s", (day, action, vacant, paying) => {
  const snapshot = at(day);
  expect(snapshot.version?.action ?? null).toBe(action);
  expect(snapshot.version?.vacant ?? null).toBe(vacant);
  expect(snapshot.version?.payingAnnual ?? null).toBe(paying);
  expect(snapshot.available).toBe(120000);
  expect(snapshot.keepNet).toBe(10200000);
});

it("compare deux projections indépendantes sans réappliquer les travaux", () => {
  const before = structuredClone(steps);
  for (let i = 0; i < 2; i++) {
    const [a, b] = compareDates(scope, steps, "2027-06-30", "2028-01-01");
    expect(a.projection).toMatchObject({ stabilized: 12500000, vacancy: 2750000, free: 0,
      collected: 9750000, cash: 1750000, delta: -8450000 });
    expect(b.projection).toMatchObject({ stabilized: 10800000, cash: 9800000, delta: -400000 });
  }
  expect(steps).toEqual(before);
});

const multi = build(scope, { ...draft, mode: "shared", singleRent: "120000",
  gross: "1300", common: "100", vacantA: "1", freeA: "2", costs: "2000", works: "0" });
it.each([
  ["2027-01-01", 0, 0], ["2027-01-31", 0, 0], ["2027-02-01", 120000, 0],
  ["2027-03-31", 120000, 0], ["2027-04-01", 120000, 12000000],
] as const)("bail multi-lots et communs au %s", (day, occupied, payingAnnual) => {
  const s = at(day, appendVersion(scope, [], multi));
  expect(s.version).toMatchObject({ occupied, payingAnnual });
  expect(s.available).toBe(120000);
  expect(s.projection?.rents).toHaveLength(1);
  expect(s.projection).toMatchObject({ vacancy: 1000000, free: 2000000, collected: 9000000, cash: 8800000 });
});

it.each([[12, 0], [13, 1], [1, 11], [0, 120], [120, 120]])(
  "aucun loyer la première année pour %i mois de vacance et %i de franchise", (vacancy, free) => {
    const r = firstYear(scope, { ...multi, contracts: [{ ...multi.contracts[0], annual: 10001, vacancy, free }] });
    expect(r.collected).toBe(0);
    expect(r.vacancy + r.free).toBe(10001);
    expect(r.cash).toBe(-200000);
  });

it.each(["2027-02-29", "2027-04-31", "2026-01-01", "2025-12-31", ""])("refuse la seconde date %s", day => {
  expect(() => at(day)).toThrow();
});
it("refuse deux baux sur B à la même date", () => {
  const overlap = { ...split, contracts: [...split.contracts, { ...split.contracts[1], ref: "C" }] };
  expect(() => at(split.start, [{ action: "Division", data: overlap }])).toThrow(/déjà couverte/);
});
it("refuse une étape dupliquée ou hors ordre", () => {
  expect(() => at(joined.start, [steps[0], steps[0]])).toThrow();
  expect(() => at(joined.start, [...steps].reverse())).toThrow();
});
it.each([{ society: "B" }, { building: "autre" }, { grossArea: 125000 }])(
  "refuse le mélange des périmètres %j même avant la seconde date", patch => {
    expect(() => at(split.start, [steps[0], { ...steps[1], data: { ...joined, ...patch } }])).toThrow();
  });
