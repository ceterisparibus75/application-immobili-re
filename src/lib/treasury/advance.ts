import { policySchema, syncSchema } from "./index-policy";
import { z } from "zod";
import type { Row } from "./model";

export const linksSchema = z.array(z.object({ debit: z.string(), credit: z.string(), code: z.string() }));
export const fixingSchema = z
  .object({
    from: z.string().date(),
    until: z.string().date(),
    milli: z.number().int().min(-100000).max(100000),
  })
  .strict()
  .refine((f) => f.from < f.until);
export type Fixing = z.infer<typeof fixingSchema>;
const rate = z.number().int().min(0).max(10000);
const money = z.number().int().min(0).max(1e13);
export const termsSchema = z
  .object({
    rateBps: rate,
    basis: z.union([z.literal(360), z.literal(365)]),
    duration: z.number().int().min(1).max(36500),
    priority: z.enum(["interest", "capital"]),
    afterDue: z.enum(["continue", "stop"]),
    variable: z
      .object({
        index: z.string().trim().min(1).max(80),
        floor: rate,
        cap: rate,
        policy: policySchema.optional(),
        fixings: z.array(fixingSchema).max(40000),
      })
      .strict()
      .refine((v) => v.floor <= v.cap && v.fixings.every((f, i) => !i || v.fixings[i - 1].until <= f.from))
      .optional(),
    annual: z.literal(true).optional(),
    late: z
      .object({
        grace: z.number().int().min(0).max(36500),
        rateBps: rate,
        fee: money,
        limit: money.optional(),
        first: z.boolean(),
        trigger: z.enum(["deadline", "notice"]),
      })
      .strict()
      .refine((p) => (p.rateBps > 0 || p.fee > 0) && (p.limit === undefined || p.limit > 0))
      .optional(),
  })
  .strict();
export const savedTermsSchema = termsSchema.extend({
  sync: syncSchema.optional(),
  notice: z.string().date().optional(),
});
export type Terms = z.infer<typeof termsSchema>;
// Zod restitue les propriétés dans l’ordre du schéma, y compris après lecture JSONB.
export const sameTerms = (a?: Terms, b?: Terms) =>
  !!a && !!b && JSON.stringify(termsSchema.parse(a)) === JSON.stringify(termsSchema.parse(b));
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;
const shift = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
function anniversary(start: string, n: number) {
  const day = new Date(start);
  day.setUTCFullYear(day.getUTCFullYear() + n);
  if (day.getUTCDate() !== Number(start.slice(8))) day.setUTCDate(0);
  return day.toISOString().slice(0, 10);
}
class CalculationIssue extends Error {}
export function advanceBalance(
  amount: number,
  start: string,
  today: string,
  terms: Terms,
  payments: { day: string; amount: number; code: string }[],
  notice?: string,
) {
  const maturity = shift(start, terms.duration);
  const late = terms.late;
  const grace = shift(maturity, late?.grace ?? 0);
  const penaltyStart = !late
    ? null
    : late.trigger === "deadline"
      ? grace
      : notice
        ? notice > grace
          ? notice
          : grace
        : null;
  const divisor = BigInt(terms.basis * 100000);
  function checked(n: number) {
    if (!Number.isSafeInteger(n)) throw new CalculationIssue("Montant hors limite de calcul.");
    return n;
  }
  const rounded = (n: bigint) => checked(Number((n + divisor / BigInt(2)) / divisor));
  let principal = amount,
    paidInterest = 0,
    paidPenalty = 0,
    capitalized = 0,
    excess = 0;
  let numerator = BigInt(0),
    lateNumerator = BigInt(0),
    fee = 0;
  const penaltyDue = () =>
    Math.min(late?.limit ?? Number.MAX_SAFE_INTEGER, fee + rounded(lateNumerator)) - paidPenalty;
  const interestDue = () => rounded(numerator) - paidInterest;
  const boundaries = new Set([start, today, maturity]);
  if (penaltyStart) boundaries.add(penaltyStart);
  const anniversaries = new Set<string>();
  if (terms.annual)
    for (let i = 1; ; i++) {
      const day = anniversary(start, i);
      if (day > today || (terms.afterDue === "stop" && day > maturity)) break;
      boundaries.add(day);
      anniversaries.add(day);
    }
  const schedule = terms.variable?.fixings ?? [];
  for (const period of schedule) {
    boundaries.add(period.from);
    boundaries.add(period.until);
  }
  const byDay = new Map<string, typeof payments>();
  for (const p of payments) {
    boundaries.add(p.day);
    const group = byDay.get(p.day) ?? [];
    group.push(p);
    byDay.set(p.day, group);
  }
  const periods: {
    from: string;
    until: string;
    days: number;
    base: number;
    rateMilli: number;
    interest: number;
    penalty: number;
    capitalized: number;
  }[] = [];
  const history = [];
  let cursor = start,
    index = 0;
  for (const day of [...boundaries].filter((d) => d >= start && d <= today).sort()) {
    const n = days(cursor, day);
    if (n > 0) {
      const base = checked(principal + capitalized);
      let rateMilli = 0;
      const beforeInterest = interestDue(),
        beforePenalty = penaltyDue();
      if (base > 0 && (terms.afterDue === "continue" || cursor < maturity)) {
        rateMilli = terms.rateBps * 10;
        if (terms.variable) {
          while (index < schedule.length && schedule[index].until <= cursor) index++;
          const fixing = schedule[index];
          if (!fixing || fixing.from > cursor)
            throw new CalculationIssue(
              "Indice manquant à partir du " + cursor.split("-").reverse().join("/") + ".",
            );
          rateMilli = Math.min(
            terms.variable.cap * 10,
            Math.max(terms.variable.floor * 10, rateMilli + fixing.milli),
          );
        }
        numerator += BigInt(base) * BigInt(rateMilli) * BigInt(n);
      }
      if (late && penaltyStart && cursor >= penaltyStart && principal > 0) {
        fee = late.fee;
        lateNumerator += BigInt(principal) * BigInt(late.rateBps * 10) * BigInt(n);
      }
      periods.push({
        from: cursor,
        until: day,
        days: n,
        base,
        rateMilli,
        interest: interestDue() - beforeInterest,
        penalty: penaltyDue() - beforePenalty,
        capitalized: 0,
      });
    }
    // Les règlements à la date anniversaire précèdent la capitalisation.
    for (const p of (byDay.get(day) ?? []).sort((a, b) => a.code.localeCompare(b.code))) {
      let available = p.amount;
      const penalty = Math.min(
        penaltyDue(),
        late?.first ? available : Math.max(0, available - principal - interestDue()),
      );
      available -= penalty;
      paidPenalty += penalty;
      const interest = Math.min(
        interestDue(),
        terms.priority === "interest" ? available : Math.max(0, available - principal),
      );
      const capital = Math.min(principal, available - interest);
      capitalized = Math.max(0, capitalized - interest);
      principal -= capital;
      paidInterest += interest;
      excess = checked(excess + available - interest - capital);
      history.push({ ...p, capital, interest, penalty, remaining: principal });
    }
    if (anniversaries.has(day)) {
      periods[periods.length - 1].capitalized = interestDue() - capitalized;
      capitalized = interestDue();
    }
    cursor = day;
  }
  const interest = interestDue(),
    penalty = penaltyDue();
  return {
    start,
    maturity,
    principal,
    interest,
    accrued: rounded(numerator),
    paidInterest,
    capitalized,
    penalty,
    paidPenalty,
    penaltyStart,
    periods,
    history,
    excess,
    total: checked(principal + interest + penalty),
  };
}

type Transfer = {
  id: string;
  amount: bigint;
  credit: string | null;
  debit: string | null;
  sourceAccount: string | null;
  targetAccount: string | null;
};
export function advanceReport(
  a: Transfer,
  terms: z.infer<typeof savedTermsSchema> | undefined,
  lender: Row[],
  borrower: Row[],
  today: string,
) {
  const notice = terms?.notice;
  const prefix = "MR" + a.id.slice(2) + "P";
  const funding = borrower.find((r) => r.actual && r.id === a.credit && r.linked === a.id);
  const issued = lender.find((r) => r.actual && r.id === a.debit && r.linked === a.id);
  const start = funding?.day;
  const issues: string[] = [];
  if (!funding || !issued) issues.push("Mise à disposition à vérifier");
  if (!terms) issues.push("Conditions de la convention à renseigner");
  const codes = new Set(
    [...lender, ...borrower].flatMap((r) => (r.repayment?.startsWith(prefix) ? [r.repayment] : [])),
  );
  const payments: { day: string; amount: number; code: string; debit: string; credit: string }[] = [];
  for (const code of codes) {
    const credits = lender.filter((r) => r.repayment === code);
    const debits = borrower.filter((r) => r.repayment === code);
    const [c] = credits,
      [d] = debits;
    if (
      !start ||
      credits.length !== 1 ||
      debits.length !== 1 ||
      !c.actual ||
      !d.actual ||
      c.conflict ||
      d.conflict ||
      c.account !== a.sourceAccount ||
      d.account !== a.targetAccount ||
      c.amount <= 0 ||
      d.amount !== -c.amount ||
      c.day < start ||
      d.day < start ||
      c.day > today ||
      d.day > today
    ) {
      issues.push("Remboursement incomplet ou ambigu · " + code);
      continue;
    }
    payments.push({ day: c.day, amount: c.amount, code, debit: d.id, credit: c.id });
  }
  let balance: ReturnType<typeof advanceBalance> | null = null;
  try {
    if (terms && start && issued)
      balance = advanceBalance(Number(a.amount), start, today, terms, payments, notice);
  } catch (error) {
    if (!(error instanceof CalculationIssue)) throw error;
    if (!terms?.sync?.pending || !error.message.startsWith("Indice manquant")) issues.push(error.message);
  }
  if (
    balance &&
    terms?.late?.trigger === "notice" &&
    !notice &&
    balance.principal > 0 &&
    today > shift(balance.maturity, terms.late.grace)
  )
    issues.push("Pénalités suspendues en attente de confirmation du déclenchement.");
  if (balance?.excess) issues.push("Excédent à vérifier");
  if (terms?.sync?.issue && balance?.total !== 0)
    issues.push(terms.variable?.index + " · " + terms.sync.issue);
  const settled = balance?.total === 0 && !issues.length;
  const next =
    prefix +
    String(Math.max(0, ...[...codes].map((c) => Number(c.slice(prefix.length)))) + 1).padStart(4, "0");
  const remaining = balance ? days(today, balance.maturity) : null;
  const remind = !settled && (issues.length > 0 || remaining === 7 || (remaining !== null && remaining <= 0));
  return { terms, notice, issues, balance, settled, next, remaining, remind };
}
