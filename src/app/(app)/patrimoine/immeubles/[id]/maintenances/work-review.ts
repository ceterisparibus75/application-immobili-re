import { toCents } from "@/lib/money-cents";
import type { Job } from "./schedule";

export type Work = Job & {
  lot: { id: string; number: string } | null;
  cost: number | null;
  isPaid: boolean;
};

export function describeWork(jobs: Work[], today: string) {
  const visits = new Map<string, number>();
  const visitKey = (job: Work) => job.provider && !job.done && job.planned && job.planned >= today
    ? JSON.stringify([job.provider.id, job.planned]) : null;
  for (const job of jobs) {
    const key = visitKey(job);
    if (key) visits.set(key, (visits.get(key) ?? 0) + 1);
  }
  return jobs.map(job => {
    const key = visitKey(job);
    const sameDay = key ? visits.get(key) ?? 0 : 0;
    const date = job.done ?? job.planned;
    const year = date?.slice(0, 4) ?? "undated";
    const cents = job.cost !== null && Number.isFinite(job.cost) && job.cost >= 0 ? toCents(job.cost) : null;
    const amount = Number.isSafeInteger(cents) ? cents : null;
    const issues: string[] = [];
    if (!date) issues.push("Date à prévoir");
    if (job.done && job.done > today) issues.push("Réalisation future à vérifier");
    if (amount === null) issues.push(job.isPaid ? "Règlement indiqué sans montant valide" : "Montant à préciser");
    if (job.lot?.id === "unknown") issues.push("Rattachement au lot à vérifier");
    return { job, year, date, amount, issues, sameDay };
  });
}

export function reviewTotals(rows: ReturnType<typeof describeWork>) {
  let total = 0, paid = 0, missing = 0, incomplete = 0, overlapping = 0;
  for (const row of rows) {
    if (row.issues.length) incomplete++;
    if (row.sameDay > 1) overlapping++;
    if (row.amount === null) missing++;
    else {
      total += row.amount;
      if (row.job.isPaid) paid += row.amount;
    }
  }
  return { amounts: Number.isSafeInteger(total) ? { total, paid, unmarked: total - paid } : null,
    missing, incomplete, overlapping };
}

// undefined = borne libre, null = saisie incorrecte.
export function costBound(raw: string) {
  if (!raw.trim()) return undefined;
  const match = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  const cents = Number(match[1] + (match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function monthlyCosts(rows: ReturnType<typeof describeWork>) {
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const month = row.date?.slice(0, 7) ?? "undated";
    const group = groups.get(month) ?? [];
    group.push(row);
    groups.set(month, group);
  }
  return Array.from(groups, ([month, group]) => ({ month, count: group.length, ...reviewTotals(group) }))
    .sort((a, b) => a.month.localeCompare(b.month));
}
