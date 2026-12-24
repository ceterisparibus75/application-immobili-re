import { it, expect } from "vitest";
import { advanceBalance, advanceReport, sameTerms, termsSchema, type Terms } from "./advance";
import type { Row } from "./model";

const terms: Terms = { rateBps: 365, basis: 365, duration: 20, priority: "interest", afterDue: "continue" };
const start = "2024-02-20";
it("réduit le capital à la date de valeur, passe le 29 février et conserve les fractions de centime", () => {
  const result = advanceBalance(100000, start, "2024-03-11", terms, [
    { day: "2024-03-01", code: "one", amount: 50100 },
  ]);
  expect(result).toMatchObject({
    principal: 50000,
    accrued: 150,
    paidInterest: 100,
    interest: 50,
    total: 50050,
    maturity: "2024-03-11",
  });
  expect(
    advanceBalance(5000, start, "2024-02-22", terms, [{ day: "2024-02-21", code: "one", amount: 1 }]),
  ).toMatchObject({ accrued: 1, interest: 0, principal: 5000 });
});
it("applique la priorité au capital, la base 360 et l’arrêt à échéance sans capitalisation", () => {
  const settings = {
    ...terms,
    priority: "capital" as const,
    rateBps: 360,
    basis: 360 as const,
    afterDue: "stop" as const,
  };
  expect(
    advanceBalance(100000, start, "2024-04-11", settings, [{ day: "2024-03-01", amount: 50000, code: "a" }]),
  ).toMatchObject({ total: 50150, interest: 150, paidInterest: 0 });
  expect(advanceBalance(100000, start, "2024-03-11", { ...terms, rateBps: 0 }, []).interest).toBe(0);
});
it("ignore les références ambiguës, les montants incompatibles et les justificatifs bancaires absents", () => {
  const a = {
    id: "MGABC",
    amount: BigInt(10000),
    credit: "c",
    debit: "d",
    sourceAccount: "L",
    targetAccount: "B",
  };
  const base: Row = {
    day: start,
    id: "d",
    label: "test",
    amount: -10000,
    actual: true,
    linked: a.id,
    kind: "transfer",
  };
  const payment = { ...base, id: "x", account: "L", repayment: "MRABCP0001", amount: 10000 };
  const run = (l: Row[], b: Row[]) =>
    advanceReport(a, terms, [base, ...l], [{ ...base, id: "c", amount: 10000 }, ...b], start);
  const opposite = { ...payment, id: "y", account: "B", amount: -10000 };
  expect(run([payment], []).balance?.principal).toBe(10000);
  expect(run([payment, payment], [opposite]).issues).toHaveLength(1);
  expect(run([payment], [{ ...opposite, amount: -9999 }]).settled).toBe(false);
  expect(run([payment], [opposite]).settled).toBe(true);
  expect(advanceReport(a, undefined, [], [], start)).toMatchObject({ balance: null, remind: true });
});

const variable = {
  index: "Indice fictif",
  floor: 200,
  cap: 400,
  fixings: [
    { from: "2025-01-01", until: "2025-01-11", milli: -500 },
    { from: "2025-01-11", until: "2025-01-21", milli: 2100 },
    { from: "2025-01-21", until: "2025-01-31", milli: 4100 },
  ],
};
it("applique indice, marge, plancher et plafond sans prolonger une valeur non connue", () => {
  const settings = { ...terms, rateBps: 100, basis: 360 as const, variable };
  const b = advanceBalance(360000, "2025-01-01", "2025-01-31", settings, []);
  expect(b.periods.map((p) => p.rateMilli)).toEqual([2000, 3100, 4000]);
  expect(b.interest).toBe(910);
  expect(() => advanceBalance(360000, "2025-01-01", "2025-02-01", settings, [])).toThrow("Indice manquant");
  expect(
    advanceBalance(360000, "2025-01-01", "2025-02-01", settings, [
      { code: "f", amount: 360910, day: "2025-01-31" },
    ]).total,
  ).toBe(0);
});
it("capitalise seulement le reliquat des intérêts annuels après versement, sans le compter deux fois", () => {
  const settings = { ...terms, duration: 730, annual: true as const, rateBps: 1000 };
  expect(advanceBalance(100000, "2025-01-01", "2027-01-01", settings, [])).toMatchObject({
    total: 121000,
    interest: 21000,
    capitalized: 21000,
  });
  const paid = advanceBalance(100000, "2025-01-01", "2027-01-01", settings, [
    { day: "2026-01-01", amount: 5000, code: "a" },
  ]);
  expect(paid).toMatchObject({ total: 115500, paidInterest: 5000, accrued: 20500, capitalized: 15500 });
  expect(paid.periods[1].base).toBe(105000);
});
const late = { grace: 2, rateBps: 365, first: true, fee: 100, trigger: "deadline" as const };
it("déclenche une seule fois après franchise, plafonne le cumul puis impute les règlements", () => {
  const settings = { ...terms, afterDue: "stop" as const, late: { ...late, limit: 125 } };
  const calc = (today: string) =>
    advanceBalance(100000, "2025-01-01", today, settings, [{ day: "2025-01-24", amount: 50, code: "v" }]);
  expect(calc("2025-01-23").penalty).toBe(0);
  expect(calc("2025-01-24")).toMatchObject({ interest: 200, paidPenalty: 50, penalty: 60, total: 100260 });
  expect(calc("2025-02-20").penalty).toBe(75);
  expect(
    advanceBalance(100000, "2025-02-20", "2025-03-30", settings, [
      { day: "2025-03-12", amount: 100200, code: "v" },
    ]).total,
  ).toBe(0);
});
it("n’applique pas de pénalité avant confirmation et ne capitalise jamais les pénalités", () => {
  const settings = { ...terms, annual: true as const, late: { ...late, trigger: "notice" as const } };
  const calc = (notice?: string) => advanceBalance(100000, "2025-01-01", "2026-01-02", settings, [], notice);
  expect(calc().penalty).toBe(0);
  expect(calc("2025-12-31")).toMatchObject({ penalty: 120, capitalized: 3650, interest: 3660 });
  expect(calc("2025-12-31").periods.at(-1)?.base).toBe(103650);
});
it("refuse les périodes superposées et les conditions discordantes", () => {
  const t = { ...terms, variable };
  expect(sameTerms(t, structuredClone(t))).toBe(true);
  expect(sameTerms(t, { ...t, annual: true })).toBe(false);
  expect(sameTerms(t, { ...t, late })).toBe(false);
  expect(
    termsSchema.safeParse({
      ...t,
      variable: { ...variable, fixings: [variable.fixings[0], variable.fixings[0]] },
    }).success,
  ).toBe(false);
});
