export type Job = {
  id: string;
  title: string;
  created: string;
  planned: string | null;
  done: string | null;
  provider: { id: string; name: string } | null;
};

const paris = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
});
export const day = (date: Date) => paris.format(date);

export const display = (value: string | null) => value ? value.split("-").reverse().join("/") : "—";
const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86400000;

function providerSummary(history: Job[], durations: number[], delays: number[], today: string) {
  const sorted = [...durations].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = !sorted.length ? null : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const open = history.filter(job => !job.done && job.planned)
    .sort((a, b) => a.planned!.localeCompare(b.planned!));
  return {
    median,
    onTime: delays.filter(delay => delay === 0).length,
    overdue: open.filter(job => job.planned! < today),
    next: open.find(job => job.planned! >= today) ?? null,
  };
}

export function schedule(jobs: Job[], today: string) {
  const groups = new Map<string, { name: string; history: Job[]; delays: number[]; durations: number[] }>();
  const pending: Job[] = [];
  const completed: Job[] = [];
  for (const job of jobs) {
    (job.done ? completed : pending).push(job);
    if (!job.provider) continue;
    const { id, name } = job.provider;
    const group = groups.get(id) ?? { name, history: [] as Job[], delays: [] as number[], durations: [] as number[] };
    group.history.push(job);
    if (job.done && job.planned && job.done <= today)
      group.delays.push(Math.max(0, days(job.planned, job.done)));
    if (job.done && job.done <= today && job.done >= job.created)
      group.durations.push(days(job.created, job.done));
    groups.set(id, group);
  }
  pending.sort((a, b) => (a.planned ?? "z").localeCompare(b.planned ?? "z"));
  completed.sort((a, b) => b.done!.localeCompare(a.done!));
  const providers = Array.from(groups, ([id, group]) => ({
    id, name: group.name,
    ...providerSummary(group.history, group.durations, group.delays, today),
    history: group.history.sort((a, b) => (b.done ?? b.planned ?? "").localeCompare(a.done ?? a.planned ?? "")),
    timed: group.durations.length,
    duration: group.durations.length ? group.durations.reduce((sum, n) => sum + n, 0) / group.durations.length : null,
    measured: group.delays.length,
    delay: group.delays.length ? group.delays.reduce((sum, n) => sum + n, 0) / group.delays.length : null,
  })).sort((a, b) => a.name.localeCompare(b.name, "fr"));
  return {
    providers, pending, completed,
    week: pending.filter(j => j.planned && j.planned >= today && days(today, j.planned) < 7),
    overdueWeek: pending.filter(j => j.planned && days(j.planned, today) >= 7),
    stale: pending.filter(j => !j.planned && days(j.created, today) >= 7)
      .sort((a, b) => a.created.localeCompare(b.created)),
    late: pending.filter(j => j.planned && j.planned < today),
    today: pending.filter(j => j.planned === today),
    undated: pending.filter(j => !j.planned),
  };
}

// Repartir du jour d’origine après un mois plus court, y compris le 29 février.
function anniversary(anchor: string, months: number) {
  const [year, month, date] = anchor.split("-").map(Number);
  const last = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month + months - 1, Math.min(last, date))).toISOString().slice(0, 10);
}

export function occurrences(anchor: string, interval: number, today: string) {
  if (![1, 3, 6, 12, 24].includes(interval) || anchor > today) return [];
  const months = (Number(today.slice(0, 4)) - Number(anchor.slice(0, 4))) * 12
    + Number(today.slice(5, 7)) - Number(anchor.slice(5, 7));
  const start = Math.max(1, Math.floor(months / interval) - 1);
  const end = anniversary(today, 12);
  const dates: string[] = [];
  for (let i = start * interval; i <= months + 24; i += interval) {
    const next = anniversary(anchor, i);
    if (next >= end) {
      if (!dates.some(date => date >= today)) dates.push(next);
      break;
    }
    if (next < today) dates[0] = next;
    else dates.push(next);
  }
  return dates;
}
