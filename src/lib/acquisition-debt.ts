import { generateAmortizationTable } from "@/actions/loan-shared";

export type Project = { date: string; value: string; price: string; works: string; income: string };
export type Offer = { amount: string; rate: string; insurance: string; months: string };

function decimal(input: string, min = 0, max = 1_000_000_000) {
  if (!/^-?\d{1,10}([.,]\d{1,2})?$/.test(input)) return null;
  const n = Number(input.replace(",", "."));
  return n >= min && n <= max ? n : null;
}

const cents = (n: number) => Math.round(n * 100);

export function simulateDebt(project: Project, offer: Offer) {
  const startDate = new Date(project.date + "T00:00:00Z");
  const amount = decimal(offer.amount, 0.01);
  const annualRate = decimal(offer.rate, 0, 100);
  const annualInsuranceRate = decimal(offer.insurance, 0, 100);
  const durationMonths = decimal(offer.months, 1, 600);
  if (!/^\d{4}-\d\d-\d\d$/.test(project.date) || !Number.isFinite(startDate.getTime())
    || startDate.toISOString().slice(0, 10) !== project.date || startDate.getUTCFullYear() < 1000
    || startDate.getUTCFullYear() > 9949 || amount === null || annualRate === null
    || annualInsuranceRate === null || durationMonths === null || !Number.isInteger(durationMonths)) return null;

  const schedule = generateAmortizationTable({
    loanType: "AMORTISSABLE", amount, annualRate, annualInsuranceRate, durationMonths, startDate,
  });
  const service = schedule.slice(0, 12).reduce((sum, line) => sum + cents(line.totalPayment), 0);
  const cost = schedule.reduce((sum, line) => sum + cents(line.totalPayment), 0) - cents(amount);
  const income = decimal(project.income, -1_000_000_000);
  const value = decimal(project.value, 0.01);
  const price = decimal(project.price, 0.01);
  const works = decimal(project.works);
  return {
    schedule, service: service / 100, cost: cost / 100,
    dscr: income === null || !service ? null : cents(income) / service,
    ltv: value === null ? null : amount / value * 100,
    annualCash: income === null ? null : (cents(income) - service) / 100,
    upfront: price === null || works === null ? null : (cents(price) + cents(works) - cents(amount)) / 100,
  };
}
