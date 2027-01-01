import { toCents } from "@/lib/money-cents";
import { toParisDayKey } from "@/lib/paris-date";
import type { LoanAmortizationLine } from "@/generated/prisma/client";

type Line = Pick<LoanAmortizationLine, "dueDate" | "totalPayment" | "isPaid" |
  "principalPayment" | "interestPayment" | "insurancePayment" |
  "principalPaidAt" | "interestPaidAt" | "insurancePaidAt">;

export function loanAgenda(lines: Line[], now: Date) {
  const today = toParisDayKey(now);
  const end = new Date(today + "T00:00:00Z");
  end.setUTCDate(end.getUTCDate() + 30);
  const until = end.toISOString().slice(0, 10);
  let upcoming = 0, past = 0, count = 0, invalid = false;
  let oldest: string | null = null;
  let next: { day: string; cents: number; partial: boolean; principal: number; interest: number; insurance: number } | null = null;
  for (const line of lines) {
    if (line.isPaid) continue;
    const amounts = [line.principalPayment, line.interestPayment, line.insurancePayment];
    if (!Number.isFinite(line.dueDate.getTime()) || ![...amounts, line.totalPayment].every(
      n => Number.isFinite(n) && n >= 0 && Number.isSafeInteger(toCents(n)))) {
      invalid = true;
      continue;
    }
    const parts = amounts.map(toCents);
    const total = parts.reduce((s, n) => s + n, 0);
    if (total !== toCents(line.totalPayment)) {
      invalid = true;
      continue;
    }
    const paid = [line.principalPaidAt, line.interestPaidAt, line.insurancePaidAt];
    const open = parts.map((n, i) => paid[i] ? 0 : n);
    const cents = open.reduce((s, n) => s + n, 0);
    if (!cents) continue;
    const day = toParisDayKey(line.dueDate);
    if (day < today) {
      if (!oldest || day < oldest) oldest = day;
      past += cents;
      count++;
    } else {
      if (day < until) upcoming += cents;
      if (!next || day < next.day) {
        next = { day, cents, partial: cents !== total, principal: open[0], interest: open[1], insurance: open[2] };
      } else if (day === next.day) {
        next.cents += cents;
        next.partial ||= cents !== total;
        next.principal += open[0];
        next.interest += open[1];
        next.insurance += open[2];
      }
    }
  }
  return { next, oldest, past, count, upcoming, invalid };
}
