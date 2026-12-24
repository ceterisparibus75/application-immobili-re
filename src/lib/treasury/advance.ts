import { z } from "zod";
import type { Row } from "./model";

export const linksSchema = z.array(z.object({ debit: z.string(), credit: z.string(), code: z.string() }));
export const termsSchema = z
  .object({
    rateBps: z.number().int().min(0).max(10000),
    basis: z.union([z.literal(360), z.literal(365)]),
    duration: z.number().int().min(1).max(36500),
    priority: z.enum(["interest", "capital"]),
    afterDue: z.enum(["continue", "stop"]),
  })
  .strict();
export type Terms = z.infer<typeof termsSchema>;
export const sameTerms = (a?: Terms, b?: Terms) =>
  !!a &&
  !!b &&
  a.rateBps === b.rateBps &&
  a.basis === b.basis &&
  a.duration === b.duration &&
  a.priority === b.priority &&
  a.afterDue === b.afterDue;
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;
export function advanceBalance(
  amount: number,
  start: string,
  today: string,
  terms: Terms,
  payments: { day: string; amount: number; code: string }[],
) {
  const maturity = new Date(Date.parse(start) + terms.duration * 86400000).toISOString().slice(0, 10);
  let principal = amount,
    paidInterest = 0,
    excess = 0,
    cursor = start,
    numerator = BigInt(0);
  const divisor = BigInt(terms.basis * 10000);
  // Conserver les fractions de centime entre deux règlements. Arrondir le cumul une seule fois.
  function accrue(until: string) {
    const end = terms.afterDue === "stop" && until > maturity ? maturity : until;
    numerator += BigInt(principal) * BigInt(terms.rateBps) * BigInt(Math.max(0, days(cursor, end)));
    cursor = until;
    return Number((numerator + divisor / BigInt(2)) / divisor);
  }
  const history = payments
    .filter((p) => p.day >= start && p.day <= today)
    .sort((a, b) => a.day.localeCompare(b.day) || a.code.localeCompare(b.code))
    .map((p) => {
      const accrued = accrue(p.day) - paidInterest;
      const interest = Math.min(
        accrued,
        terms.priority === "interest" ? p.amount : Math.max(0, p.amount - principal),
      );
      const capital = Math.min(principal, p.amount - interest);
      principal -= capital;
      paidInterest += interest;
      excess += p.amount - interest - capital;
      return { ...p, capital, interest, remaining: principal };
    });
  const accrued = accrue(today);
  const interest = accrued - paidInterest;
  return {
    start,
    maturity,
    principal,
    interest,
    accrued,
    paidInterest,
    history,
    excess,
    total: principal + interest,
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
  terms: Terms | undefined,
  lender: Row[],
  borrower: Row[],
  today: string,
) {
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
  const balance =
    terms && start && issued ? advanceBalance(Number(a.amount), start, today, terms, payments) : null;
  if (balance?.excess) issues.push("Excédent à vérifier");
  const settled = balance?.total === 0 && !issues.length;
  const next =
    prefix +
    String(Math.max(0, ...[...codes].map((c) => Number(c.slice(prefix.length)))) + 1).padStart(4, "0");
  const remaining = balance ? days(today, balance.maturity) : null;
  const remind = !settled && (issues.length > 0 || remaining === 7 || (remaining !== null && remaining <= 0));
  return { terms, issues, balance, settled, next, remaining, remind };
}
