import { toCents } from "@/lib/money-cents";
import type { Instalment } from "./loan-calendar";

export type Debit = Instalment & { id: string; label: string; lender: string };
export function plusDays(today: string, n: number) {
  return new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10);
}
export function readEuros(raw: string) {
  const value = raw.trim();
  if (!value) return 0;
  if (!/^\d{1,10}([,.]\d{1,2})?$/.test(value)) return null;
  return toCents(Number(value.replace(",", ".")));
}

export type Scenario = {
  cash: number; floor: number; receipt: number; when: string;
  hold: number; delay: number;
};

// La réserve et la provision sont bloquées dès l'ouverture. Seules les
// échéances connues de J à J+90 sont imputées, sans reconduire une mensualité.
export function coverage(rows: Debit[], today: string, s: Scenario) {
  const dates = new Map<string, Debit[]>();
  for (const x of rows) {
    const group = dates.get(x.day) ?? [];
    group.push(x);
    dates.set(x.day, group);
  }
  const delayed = plusDays(s.when, s.delay);
  let cumulative = 0;
  const opening = s.cash - s.floor - s.hold;
  const days = Array.from({ length: 91 }, (_, i) => {
    const day = plusDays(today, i);
    const loans = dates.get(day) ?? [];
    const amount = loans.reduce((n, x) => n + x.cents, 0);
    cumulative += amount;
    const base = opening - cumulative;
    return {
      day, loans, amount, cumulative, base,
      normal: base + (day >= s.when ? s.receipt : 0),
      late: base + (day >= delayed ? s.receipt : 0),
    };
  });
  const weeks = Array.from({ length: 13 }, (_, i) => {
    const slice = days.slice(i * 7, i * 7 + 7);
    return {
      start: slice[0].day, end: slice[6].day,
      amount: slice.reduce((a, x) => a + x.amount, 0),
      close: slice[6].normal, low: Math.min(...slice.map(x => x.normal)),
      entries: slice.filter(x => x.amount > 0),
    };
  });
  function result(key: "normal" | "late" | "base") {
    const low = days.reduce((a,b) => a[key] <= b[key] ? a : b);
    const gap = Math.max(0, -opening, -low[key]);
    return {
      gap, first: opening < 0 ? today : days.find(x => x[key] < 0)?.day,
      worst: opening < low[key] ? today : low.day,
      negative: days.filter(x => x[key] < 0).length,
      end: days[90][key],
    };
  }
  return {
    days, weeks, opening, delayed, cumulative,
    peak: weeks.reduce((a,b) => a.amount >= b.amount ? a : b),
    heavy: days.reduce((a,b) => a.amount >= b.amount ? a : b),
    grouped: days.filter(x => new Set(x.loans.map(l => l.id)).size > 1),
    normal: result("normal"), late: result("late"), base: result("base"),
  };
}
