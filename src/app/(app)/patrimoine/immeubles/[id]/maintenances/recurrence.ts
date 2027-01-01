import { toCents } from "@/lib/money-cents";
import { normalizeNumberInput } from "@/lib/number-input";
import { describeWork, reviewTotals, type Work } from "./work-review";

type Row = ReturnType<typeof describeWork>[number];
const civilDay = (date: string) => Date.parse(date) / 86400000;

export function repairHistory(jobs: Work[], today: string, period: number, threshold: number) {
  const end = civilDay(today);
  const groups = new Map<string, Row[]>();
  let unidentified = 0;
  for (const row of describeWork(jobs, today)) {
    const { job } = row;
    if (!job.done) continue;
    const age = end - civilDay(job.done);
    if (!Number.isInteger(age) || age < 0 || age >= period) continue;
    const title = job.title.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
    if (!title || job.lot?.id === "unknown") {
      unidentified++;
      continue;
    }
    const key = JSON.stringify([job.lot?.id ?? null, title]);
    const rows = groups.get(key);
    if (rows) rows.push(row);
    else groups.set(key, [row]);
  }
  const history = Array.from(groups, ([key, rows]) => {
    rows.sort((a, b) => b.job.done!.localeCompare(a.job.done!) || a.job.id.localeCompare(b.job.id));
    const dates = [...new Set(rows.map(r => r.job.done!))];
    const intervals = dates.slice(1).map((date, i) => civilDay(dates[i]) - civilDay(date));
    const close = intervals.filter(n => n <= threshold).length;
    const { amounts, missing } = reviewTotals(rows);
    return {
      key, rows, dates, close, intervals, missing,
      title: rows[0].job.title.trim(),
      lot: rows[0].job.lot?.number ?? "Tout l’immeuble",
      total: amounts && missing < rows.length ? amounts.total : null,
    };
  });
  history.sort((a, b) => b.close - a.close || b.dates.length - a.dates.length ||
    b.dates[0].localeCompare(a.dates[0]) || a.key.localeCompare(b.key));
  return { history, unidentified };
}

function positiveCents(raw: string) {
  const value = normalizeNumberInput(raw);
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) return null;
  const amount = toCents(Number(value));
  return amount > 0 ? amount : null;
}

// Les dépenses passées ne sont pas ajoutées au coût des deux options futures.
export function compareOptions(quote: string, unit: string, quantity: string) {
  const replacement = positiveCents(quote);
  const repair = positiveCents(unit);
  if (!replacement || !repair || !/^[1-9]\d{0,2}$/.test(quantity)) return null;
  const repairs = repair * Number(quantity);
  return { replacement, repairs, difference: repairs - replacement, threshold: Math.ceil(replacement / repair) };
}
