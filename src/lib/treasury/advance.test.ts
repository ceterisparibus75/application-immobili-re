import { it, expect } from "vitest";
import { advanceBalance, advanceReport, type Terms } from "./advance";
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
