import { shift, types, type Kind } from "@/lib/treasury/model";

type Entry = { day: string; kind: Kind; remaining: number; label: string };
const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function filterDue<T extends Entry>(rows: T[], today: string,
  period: string, direction: string, nature: string, search: string, context: (r: T) => string) {
  const end = shift(today, period === "month" ? 29 : 7);
  const query = normalize(search);
  return rows.filter(r => {
    if (period === "overdue" && r.day >= today) return false;
    if (period === "today" && r.day !== today) return false;
    if ((period === "week" || period === "month") && (r.day < today || r.day > end)) return false;
    if (direction === "in" && r.remaining <= 0) return false;
    if (direction === "out" && r.remaining >= 0) return false;
    if (nature === "loan" ? !["principal","interest","insurance"].includes(r.kind)
      : nature !== "all" && r.kind !== nature) return false;
    return !query || normalize([r.label, types[r.kind], context(r)].join(" ")).includes(query);
  });
}

export function totals(rows: Pick<Entry, "remaining">[]) {
  let income = 0, expense = 0;
  for (const {remaining} of rows) {
    if (remaining > 0) income += remaining;
    else expense -= remaining;
  }
  return { income, expense, net: income - expense };
}

export function scenarioGap(base: number | null, stress: number | null) {
  return base === null || stress === null ? null : stress - base;
}

export function minimumCents(value: string) {
  const clean = value.trim();
  if (!clean) return 0;
  if (!/^\d{1,11}([.,]\d{1,2})?$/.test(clean)) return null;
  const [whole, fraction = ""] = clean.split(/[.,]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function orderDue<T extends Pick<Entry, "day" | "remaining">>(rows: T[], minimum: number | null, order: string) {
  if (minimum === null) return [];
  return rows.filter(r => Math.abs(r.remaining) >= minimum).sort((a,b) => {
    const byDate = a.day.localeCompare(b.day);
    if (order === "latest") return -byDate;
    if (order === "amount") return Math.abs(b.remaining) - Math.abs(a.remaining) || byDate;
    return byDate;
  });
}

export function dayTotals(rows: Pick<Entry, "day" | "remaining">[]) {
  const days = new Map<string, { income: number; expense: number; net: number }>();
  for (const {day, remaining} of rows) {
    const group = days.get(day) ?? { income: 0, expense: 0, net: 0 };
    if (remaining > 0) group.income += remaining;
    else group.expense -= remaining;
    group.net += remaining;
    days.set(day, group);
  }
  return [...days].sort(([a],[b]) => a.localeCompare(b));
}
