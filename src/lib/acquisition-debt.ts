import { projectDebt } from "./loan-debt-profile";
import { addMonthsClamped, generateAmortizationTable } from "@/actions/loan-shared";

export type Project = { cash?: string; date: string; value: string; price: string; works: string; income: string };
export type Offer = { grace?: string; amount: string; rate: string; insurance: string; months: string };

function decimal(input: string, min = 0, max = 1_000_000_000) {
  if (!/^-?\d{1,10}([.,]\d{1,2})?$/.test(input)) return null;
  const n = Number(input.replace(",", "."));
  return n >= min && n <= max ? n : null;
}

const cents = (n: number) => Math.round(n * 100);

export function simulateDebt(project: Project, offer: Offer, name = "A") {
  const startDate = new Date(project.date + "T00:00:00Z");
  const amount = decimal(offer.amount, 0.01);
  const annualRate = decimal(offer.rate, 0, 100);
  const annualInsuranceRate = decimal(offer.insurance, 0, 100);
  const grace = decimal(offer.grace ?? "0", 0, 599);
  const durationMonths = decimal(offer.months, 1, 600);
  if (!/^\d{4}-\d\d-\d\d$/.test(project.date) || !Number.isFinite(startDate.getTime())
    || startDate.toISOString().slice(0, 10) !== project.date || startDate.getUTCFullYear() < 1000
    || startDate.getUTCFullYear() > 9949 || amount === null || annualRate === null
    || annualInsuranceRate === null || durationMonths === null || !Number.isInteger(durationMonths)
    || grace === null || !Number.isInteger(grace) || grace >= durationMonths) return null;

  const terms = { amount, annualRate, annualInsuranceRate, startDate };
  // Keep the original day of month after a short month in the grace period.
  const coupons = grace ? generateAmortizationTable({
    ...terms, loanType: "IN_FINE", durationMonths: grace + 1,
  }).slice(0, grace) : [];
  const repayments = generateAmortizationTable({
    ...terms, loanType: "AMORTISSABLE", durationMonths: durationMonths - grace,
  }).map(line => ({
    ...line, period: line.period + grace, dueDate: addMonthsClamped(startDate, line.period + grace),
  }));
  const schedule = [...coupons, ...repayments];
  const service = schedule.slice(0, 12).reduce((sum, line) => sum + cents(line.totalPayment), 0);
  const cost = schedule.reduce((sum, line) => sum + cents(line.totalPayment), 0) - cents(amount);
  const income = decimal(project.income, -1_000_000_000);
  const value = decimal(project.value, 0.01);
  const price = decimal(project.price, 0.01);
  const works = decimal(project.works);
  const cash = decimal(project.cash ?? "", -1_000_000_000);
  const upfront = price === null || works === null ? null : cents(price) + cents(works) - cents(amount);
  const opening = cash === null || upfront === null ? null : cents(cash) - upfront;
  const scope = { company: "simulation", offer: name };
  const projection = projectDebt(scope, project.date, opening, schedule.map(line => ({ ...scope, line, settled: false })));
  return {
    projection, afterPurchase: opening === null ? null : opening / 100,
    schedule, service: service / 100, cost: cost / 100,
    dscr: income === null || !service ? null : cents(income) / service,
    ltv: value === null ? null : amount / value * 100,
    annualCash: income === null ? null : (cents(income) - service) / 100,
    upfront: upfront === null ? null : upfront / 100,
  };
}
