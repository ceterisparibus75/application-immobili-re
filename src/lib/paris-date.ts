/**
 * Dates métier en Europe/Paris (M3) — module PUR.
 *
 * Les baux, échéances de révision et périodes de facturation sont des JOURS
 * calendaires français. En production le serveur tourne en UTC : un instant
 * stocké à minuit Paris (ex. 2025-12-31T23:00:00Z = 01/01/2026 à Paris) était
 * lu « 31/12/2025 » par les getters locaux. Ce module ramène tout instant à son
 * jour calendaire parisien.
 *
 * Convention : un « jour Paris » est représenté par un `Date` à MINUIT LOCAL du
 * processus portant l'année/mois/jour du calendrier parisien. Les getters
 * locaux (`getFullYear`, `getMonth`, `getDate`) et l'arithmétique de calendrier
 * existante (`new Date(y, m, d)`, `addMonthsClamped`…) restent donc valables,
 * que le processus tourne en UTC (serveur) ou en Europe/Paris (poste de dev).
 * Hypothèse : fuseau du processus à l'ouest de Paris ou égal (UTC, Europe/*,
 * Amériques), seul cas où `toParisDay` est idempotent.
 */

export const PARIS_TIME_ZONE = "Europe/Paris";

const DAY_MS = 86_400_000;

const partsFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: PARIS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Année, mois (1–12) et jour du calendrier parisien de l'instant `date`. */
export function getParisDateParts(date: Date): { year: number; month: number; day: number } {
  const parts = partsFormatter.formatToParts(date);
  const get = (type: "year" | "month" | "day") => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

/** Jour calendaire Europe/Paris de `date` (minuit local du processus, cf. convention). */
export function toParisDay(date: Date): Date {
  const { year, month, day } = getParisDateParts(date);
  return new Date(year, month - 1, day);
}

/** Aujourd'hui en Europe/Paris (`now` injectable pour les tests). */
export function parisToday(now: Date = new Date()): Date {
  return toParisDay(now);
}

/** Jour calendaire Europe/Paris au format AAAA-MM-JJ (comparable lexicographiquement). */
export function toParisDayKey(date: Date): string {
  const { year, month, day } = getParisDateParts(date);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Ajoute `days` jours calendaires à un jour Paris (insensible aux changements d'heure). */
export function addParisDays(day: Date, days: number): Date {
  const { year, month, day: d } = getParisDateParts(day);
  return new Date(year, month - 1, d + days);
}

/** Nombre de jours calendaires parisiens de `from` à `to` (positif si `to` est après). */
export function parisDaysBetween(from: Date, to: Date): number {
  const a = getParisDateParts(from);
  const b = getParisDateParts(to);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS);
}

/** Comparaison de jours parisiens : < 0, 0 ou > 0. */
export function compareParisDays(a: Date, b: Date): number {
  const ka = toParisDayKey(a);
  const kb = toParisDayKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/** Libellé fr-FR (JJ/MM/AAAA par défaut) d'un jour, en Europe/Paris. */
export function formatDateFr(date: Date, options: Intl.DateTimeFormatOptions = {}): string {
  return date.toLocaleDateString("fr-FR", { ...options, timeZone: PARIS_TIME_ZONE });
}

const clockFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: PARIS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * Instant (UTC) de minuit à Paris le 1er du mois `month` (1–12, débordement accepté :
 * 13 = janvier suivant, 0 = décembre précédent) — bornes d'un mois civil parisien (A448).
 * Aucun changement d'heure n'a lieu un 1er à minuit : le décalage lu à minuit UTC vaut.
 */
export function parisMonthStart(year: number, month: number): Date {
  const utcMidnight = Date.UTC(year, month - 1, 1);
  const parts = clockFormatter.formatToParts(new Date(utcMidnight));
  const get = (type: "year" | "month" | "day" | "hour" | "minute") => Number(parts.find((p) => p.type === type)?.value);
  const parisClock = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return new Date(utcMidnight - (parisClock - utcMidnight));
}
