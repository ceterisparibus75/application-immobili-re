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
