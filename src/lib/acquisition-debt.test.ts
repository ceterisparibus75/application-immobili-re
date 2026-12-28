import { expect, it } from "vitest";
import { simulateDebt } from "./acquisition-debt";

const project = { date: "2028-01-31", value: "500000", price: "500000", works: "30000", income: "36000" };
const offer = { amount: "400000", rate: "3,5", insurance: "0,24", months: "240" };

it.each(Array.from({ length: 12 }, (_, i) => i))("compare le dossier %i à la valeur actuelle des annuités", i => {
  const capital = 100000 + i * 25000;
  const months = 60 + i * 12;
  const rate = i * 0.5;
  const result = simulateDebt(project, { ...offer, months: String(months), amount: String(capital), rate: String(rate) })!;
  const factor = Array.from({ length: months }, (_, n) => (1 + rate / 1200) ** -(n + 1)).reduce((a,b) => a+b);
  const service = 12 * (Math.round(capital / factor * 100) + capital * 0.02) / 100;
  expect(result.service).toBeCloseTo(service, 4);
  expect(result.dscr).toBeCloseTo(36000 / service, 5);
  expect(result.ltv).toBeCloseTo(capital / 5000, 5);
  expect(result.annualCash).toBeCloseTo(36000 - service, 2);
  expect(result.upfront).toBe(530000 - capital);
  expect(result.schedule[0].dueDate.toISOString().slice(0,10)).toBe("2028-02-29");
  expect(result.schedule[1].dueDate.toISOString().slice(0,10)).toBe("2028-03-31");
  expect(result.schedule[months-1].remainingBalance).toBe(0);
  expect(result.schedule.reduce((sum,line) => sum + Math.round(line.principalPayment * 100),0)).toBe(capital * 100);
});

it.each([{ rate: "" }, { rate: "-1" }, { rate: "NaN" }, { months: "601" }, { months: "1.5" }, { amount: "0" }, { insurance: "0.001" }])("refuse %j", partial => {
  expect(simulateDebt(project, { ...offer, ...partial })).toBeNull();
});

it("évite les ratios trompeurs et respecte les dates civiles", () => {
  expect(simulateDebt({ ...project, date: "2027-02-29" }, offer)).toBeNull();
  expect(simulateDebt({ ...project, value: "0", income: "", works: "" }, offer)).toMatchObject({ dscr: null, ltv: null, upfront: null, annualCash: null });
  expect(simulateDebt(project, { ...offer, amount: "1000", rate: "0", insurance: "0", months: "3" })).toMatchObject({ cost: 0, service: 1000, dscr: 36 });
});

const example = { ...project, date: "2027-01-31", cash: "160000" };

it.each([
  ["3,5", 2399.44, 2280048, 360176, 28798.08],
  ["5,5", 2831.34, 2150535, -114705, 33978.60],
] as const)("rapproche les horizons sans addition à %s %%", (rate, last, week, month, service) => {
  const result = simulateDebt(example, { ...offer, rate })!;
  expect(result).toMatchObject({ upfront: 130000, afterPurchase: 30000, service });
  expect(result.schedule[239]).toMatchObject({ remainingBalance: 0, totalPayment: last });
  const { weeks, months } = result.projection!;
  expect(weeks).toHaveLength(13);
  expect(months).toHaveLength(12);
  expect(weeks[12]).toMatchObject({ end: "2027-05-02", balance: week });
  expect(months[11]).toMatchObject({ end: "2028-01-31", balance: month });
  expect(months.reduce((sum, row) => sum + row.count, 0)).toBe(11);
  for (const row of [...weeks, ...months]) expect(row.total).toBe(row.principal + row.interest + row.insurance);
});

it("conserve le 31 après différé et solde le reliquat", () => {
  const result = simulateDebt(example, { amount: "1000", months: "4", rate: "12", insurance: "1,2", grace: "1" })!;
  expect(result.schedule[0]).toMatchObject({ principalPayment: 0, interestPayment: 10, insurancePayment: 1, totalPayment: 11, remainingBalance: 1000 });
  expect(result.schedule[1].dueDate.toISOString().slice(0, 10)).toBe("2027-03-31");
  expect(result.schedule[3]).toMatchObject({ principalPayment: 336.66, totalPayment: 341.03, remainingBalance: 0 });
  expect(result.service).toBe(1034.07);
});

it("refuse un différé indéterminé ou sans amortissement et préserve le solde inconnu", () => {
  for (const grace of ["", "-1", "1.5", "240"]) expect(simulateDebt(example, { ...offer, grace })).toBeNull();
  expect(simulateDebt(project, offer)!.projection!.weeks[12].balance).toBeNull();
});
