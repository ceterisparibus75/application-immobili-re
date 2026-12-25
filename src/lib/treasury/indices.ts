import Papa from "papaparse";
import type { z } from "zod";
import type { savedTermsSchema, Fixing } from "./advance";
import { isDaily, series, type Policy } from "./index-policy";

type Code = Policy["series"];
export type Feed = Map<string, string> & {
  sources?: Map<string, string>;
  conflicts?: Set<string>;
  error?: string;
  expectedAfter?: string;
};
type Saved = z.infer<typeof savedTermsSchema>;
const iso = (d: number) => new Date(d).toISOString().slice(0, 10);
const shift = (day: string, n: number) => iso(Date.parse(day) + n * 86400000);

// Gregorian Easter (Meeus). TARGET closes on Good Friday and Easter Monday.
export function open(day: string) {
  const y = Number(day.slice(0, 4)),
    a = y % 19,
    b = Math.floor(y / 100),
    c = y % 100,
    h = (19 * a + b - Math.floor(b / 4) - Math.floor((8 * b + 13) / 25) + 15) % 30,
    l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7,
    offset = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  const easter = iso(Date.UTC(y, Math.floor(offset / 31) - 1, (offset % 31) + 1));
  return (
    ![0, 6].includes(new Date(day).getUTCDay()) &&
    !["01-01", "05-01", "12-25", "12-26"].includes(day.slice(5)) &&
    shift(easter, -2) !== day &&
    shift(easter, 1) !== day
  );
}
export function reset(p: Policy, from: string, start = from) {
  const months = { daily: 0, monthly: 1, quarterly: 3, semiannual: 6, annual: 12 }[p.cadence];
  const year = Number(from.slice(0, 4)),
    month = Number(from.slice(5, 7)) - 1;
  const until = months ? iso(Date.UTC(year, month - (month % months) + months, 1)) : shift(from, 1);
  const boundary = months ? iso(Date.UTC(year, month - (month % months), 1)) : from;
  let period = boundary < start ? start : boundary;
  if (isDaily(p.series)) {
    while (!open(period)) period = shift(period, -1);
    for (let n = 0; n < p.lag; n++) {
      do {
        period = shift(period, -1);
      } while (!open(period));
    }
  } else if (p.lag)
    period = iso(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1 - p.lag, 1)).slice(0, 7);
  if (p.series === "ESTR") {
    while (!open(period)) period = shift(period, -1);
    do {
      period = shift(period, -1);
    } while (!open(period));
  }
  return { period, until };
}

export function parseFeed(code: Code, csv: string) {
  const parsed = Papa.parse<Record<string, string>>(csv, { header: true, skipEmptyLines: "greedy" });
  const feed: Feed = new Map();
  if (parsed.errors.length || !parsed.data.length) throw Error("CSV invalide");
  for (const r of parsed.data) {
    const d = r.TIME_PERIOD,
      raw = r.OBS_VALUE;
    const date = code.startsWith("EUR") ? d + "-01" : d;
    if (
      r.KEY !== series[code][1] ||
      r.UNIT_MULT !== "0" ||
      (code === "ESTR" ? r.UNIT_MEASURE !== "PC" : r.UNIT !== "PCPA") ||
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      iso(Date.parse(date)) !== date ||
      feed.has(d) ||
      r.OBS_STATUS !== "A" ||
      !/^[-]?\d+(\.\d{1,10})?$/.test(raw) ||
      Math.abs(Number(raw)) > 100
    )
      throw Error("Observation BCE invalide");
    feed.set(d, raw);
  }
  return feed;
}
export async function download(code: Code, start: string, today: string) {
  if (isDaily(code)) throw Error("Série hors BCE");
  const key = series[code][1].replace(".", "/");
  const size = code.startsWith("EUR") ? 7 : 10;
  const url =
    "https://data-api.ecb.europa.eu/service/data/" +
    key +
    "?startPeriod=" +
    start.slice(0, size) +
    "&endPeriod=" +
    (size === 7 ? shift(today.slice(0, 7) + "-01", -1) : today).slice(0, size) +
    "&format=csvdata";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) throw Error();
      return parseFeed(code, await response.text());
    } catch {
      if (attempt) return null;
    }
  }
  return null;
}

function milli(raw: string) {
  const [whole, fraction = ""] = raw.replace("-", "").split(".");
  return (
    (raw.startsWith("-") ? -1 : 1) *
    (Number(whole) * 1000 + Number(fraction.padEnd(3, "0").slice(0, 3)) + Number(Number(fraction[3]) >= 5))
  );
}

export function refresh(saved: Saved, start: string, day: string, now: Date, feed: Feed | null): Saved {
  const v = saved.variable,
    p = v?.policy;
  if (!v || !p) return saved;
  const observations = { ...saved.sync?.observations };
  const added: Fixing[] = [];
  let warning: string | undefined;
  const provider = isDaily(p.series) ? "Euribor" : "BCE";
  function finish(problem?: string, pending?: string) {
    const issue = [warning, problem].filter(Boolean).join(" · ");
    return {
      ...saved,
      variable: { ...v!, fixings: [...v!.fixings, ...added].sort((a, b) => a.from.localeCompare(b.from)) },
      sync: {
        checkedAt: now.toISOString(),
        observations,
        ...(pending ? { pending } : {}),
        ...(issue ? { issue } : {}),
      },
    };
  }
  if (feed?.error) return finish(feed.error);
  const end = shift(start, saved.duration);
  let cursor = start,
    i = 0,
    previous: number | undefined;
  while (cursor <= day && (saved.afterDue === "continue" || cursor < end)) {
    while (i < v.fixings.length && v.fixings[i].until <= cursor) previous = v.fixings[i++].milli;
    const fixed = v.fixings[i];
    if (fixed?.from <= cursor) {
      const ref = observations[fixed.from];
      if (ref && feed?.conflicts?.has(ref.period)) warning ??= "Sources Euribor divergentes le " + ref.period;
      else if (ref && (!feed || !feed.has(ref.period)))
        warning ??= provider + " indisponible ou valeur absente pour " + ref.period;
      else if (ref && Number(feed?.get(ref.period)) !== Number(ref.raw))
        warning ??=
          "Correction " + provider + " du " + ref.period + " à vérifier. Valeur initiale conservée.";
      cursor = fixed.until;
      continue;
    }
    const { period, until } = reset(p, cursor, start);
    if (!feed)
      return finish(
        "Données " + provider + " indisponibles ou invalides. Nouvelle tentative au prochain contrôle.",
      );
    if (feed.conflicts?.has(period)) return finish("Sources Euribor divergentes le " + period);
    const raw = feed.get(period);
    if (!raw && feed.expectedAfter && period >= feed.expectedAfter) return finish(undefined, period);
    if (!raw) return finish("Publication " + provider + " manquante pour " + period);
    const value = milli(raw);
    if (previous !== undefined && Math.abs(value - previous) > p.maxJumpBps * 10)
      return finish(
        "Variation supérieure à " +
          p.maxJumpBps +
          " pb pour " +
          period +
          " (" +
          raw +
          " %). Vérifier avant saisie manuelle.",
      );
    if (v.fixings.length + added.length >= 40000) return finish("Limite de périodes atteinte.");
    const next = fixed && fixed.from < until ? fixed.from : until;
    const source = feed.sources?.get(period);
    observations[cursor] = { period, raw, ...(source ? { source } : {}) };
    added.push({ from: cursor, until: next, milli: value });
    previous = value;
    cursor = next;
  }
  return finish();
}
