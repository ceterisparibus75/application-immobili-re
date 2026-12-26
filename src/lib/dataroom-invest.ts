import { z } from "zod";
import { roundCents } from "@/lib/invoice-rounding";

const number = z.number().finite();
const money = number.min(0).max(999_999_999_999.99);
const positiveAmount = money.positive().refine((n) => roundCents(n) === n, "Montant au centime requis");
export const investmentModes = z.enum(["MANUAL", "ASSISTED", "AUTO"]);
export const stages = z.enum(["RECEIVED", "REVIEW", "SHORTLIST", "DECLINED"]);
export const bidLabels = {
  RECEIVED: "Reçue",
  REVIEW: "En analyse",
  SHORTLIST: "Présélection",
  DECLINED: "Écartée",
};
const form = z
  .object({
    requestId: z.string().uuid(),
    revision: z.number().int().positive(),
    amount: positiveAmount,
    conditions: z.string().trim().max(1200),
  })
  .strict();
export const proposal = z.discriminatedUnion("kind", [
  form.extend({
    kind: z.literal("ACQUISITION"),
    financing: z.enum(["Fonds propres", "Emprunt", "Mixte"]),
    closingDays: number.int().min(1).max(730).optional(),
  }),
  form.extend({
    kind: z.literal("FINANCING"),
    rate: number.min(0).max(100),
    months: number.int().min(1).max(600),
    fees: money.refine((n) => n === roundCents(n)),
  }),
]);
export type Proposal = z.infer<typeof proposal>;
export type Bid = Proposal & { id: string; createdAt: string; status: z.infer<typeof stages> };

const count = number.int().min(0);
const amount = number.min(-1e14).max(1e14);
// Explicit projection. No tenant, address, document key, account details or internal diagnostic text.
export const summarySchema = z
  .object({
    at: z.string().datetime(),
    from: z.string().datetime(),
    buildings: z
      .array(
        z
          .object({
            name: z.string().max(250),
            city: z.string().max(250),
            area: number.min(0),
            occupied: count,
            lots: count,
            rent: money,
            ownerCosts: amount,
            futureWorks: amount,
            completedWorks: amount,
            diagnostics: count,
            expired: count,
            activeLeases: count,
            expiring: count,
          })
          .strict(),
      )
      .min(1)
      .max(50),
    invoiced: amount,
    collected: amount,
    expiry: z.array(z.object({ year: count, leases: count, rent: money }).strict()),
    debt: z.object({ loans: count, outstanding: money, payments: money }).strict().nullable(),
  })
  .strict();
export type Summary = z.infer<typeof summarySchema>;
export type GuestInvestment = {
  summary: Summary;
  offerType: "ACQUISITION" | "FINANCING" | "CLOSED";
  deadline: string | null;
  revision: number;
  history: Bid[];
};

export function totals(s: Summary) {
  const sum = (pick: (asset: Summary["buildings"][number]) => number) =>
    roundCents(s.buildings.reduce((total, asset) => total + pick(asset), 0));
  const lots = sum((b) => b.lots);
  const area = sum((b) => b.area);
  const occupied = sum((b) => b.occupied);
  const rent = sum((b) => b.rent);
  const ownerCosts = sum((b) => b.ownerCosts);
  const net = roundCents(rent - ownerCosts);
  return {
    lots,
    area,
    occupied,
    occupancy: lots ? roundCents((100 * occupied) / lots) : null,
    rent,
    ownerCosts,
    net,
    futureWorks: sum((b) => b.futureWorks),
    completedWorks: sum((b) => b.completedWorks),
    expiring: sum((b) => b.expiring),
    expired: sum((b) => b.expired),
    coverage: s.debt?.payments ? roundCents(net / s.debt.payments) : null,
  };
}

export const scenario = z
  .object({
    price: positiveAmount,
    equity: positiveAmount,
    fees: money,
    works: money,
    rent: money,
    vacancy: number.min(0).max(100),
    growth: number.min(-100).max(50),
    expenses: money,
    rate: number.min(0).max(100),
    term: number.int().min(1).max(50),
    exitPrice: money,
    years: z.union([z.literal(5), z.literal(10), z.literal(15)]),
  })
  .strict()
  .refine((x) => x.equity <= roundCents(x.price + x.fees + x.works));
export type Scenario = z.infer<typeof scenario>;

// Only a single transition from negative flows to positive ones has an unambiguous IRR here.
export function internalReturn(flows: number[]) {
  if (!(flows[0] < 0) || flows.some((f) => !Number.isFinite(f))) return null;
  const firstPositive = flows.findIndex((f) => f > 0);
  if (firstPositive < 1 || flows.slice(firstPositive).some((f) => f < 0)) return null;
  const npv = (r: number) => flows.reduce((t, f, year) => t + f / (1 + r) ** year, 0);
  let low = -0.999999,
    high = 1;
  while (npv(high) > 0 && high < 1e9) high *= 2;
  if (npv(low) < 0 || npv(high) > 0) return null;
  for (let i = 0; i < 80; i++) {
    const mid = (low + high) / 2;
    if (npv(mid) > 0) low = mid;
    else high = mid;
  }
  return roundCents((100 * (low + high)) / 2);
}

export function instalment(principal: number, ratePercent: number, months: number) {
  const rate = ratePercent / 1200;
  return roundCents(
    rate === 0 ? principal / months : (principal * rate) / -Math.expm1(-months * Math.log1p(rate)),
  );
}

export function simulate(raw: Scenario) {
  const result = scenario.safeParse(raw);
  if (!result.success) return null;
  const s = result.data;
  const basis = roundCents(s.price + s.fees + s.works);
  const loan = roundCents(basis - s.equity);
  const months = s.term * 12;
  const payment = instalment(loan, s.rate, months);
  const flows = [-s.equity];
  const schedule = [];
  let outstanding = loan;
  for (let year = 1; year <= s.years; year++) {
    let service = 0;
    for (let month = 1; month <= 12 && outstanding > 0; month++) {
      const index = (year - 1) * 12 + month;
      const due = roundCents(outstanding + roundCents((outstanding * s.rate) / 1200));
      const paid = index === months ? due : Math.min(due, payment);
      service = roundCents(service + paid);
      outstanding = roundCents(due - paid);
    }
    const income = roundCents(s.rent * (1 - s.vacancy / 100) * (1 + s.growth / 100) ** (year - 1));
    const net = roundCents(income - s.expenses);
    const cash = roundCents(net - service);
    schedule.push({ year, income, net, service, cash, outstanding });
    flows.push(roundCents(cash + (year === s.years ? s.exitPrice - outstanding : 0)));
  }
  return {
    schedule,
    payment,
    loan,
    irr: internalReturn(flows),
    exitEquity: roundCents(s.exitPrice - outstanding),
    grossYield: roundCents((100 * s.rent) / s.price),
    netYield: roundCents((100 * schedule[0].net) / basis),
    coverage: schedule[0].service ? roundCents(schedule[0].net / schedule[0].service) : null,
    stressedPayment: instalment(loan, s.rate + 1, months),
  };
}

export const eur = (v: number) =>
  new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(v);
export const date = (v: string) =>
  new Date(v).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" });
