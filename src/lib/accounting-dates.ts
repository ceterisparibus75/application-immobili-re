/**
 * Dates comptables — module PUR, source unique (audit Codex du 17/12/2026,
 * anomalies A17 et A19).
 *
 * Une date comptable est un JOUR du calendrier parisien (Europe/Paris), quel
 * que soit le fuseau du processus (UTC en production, Europe/Paris sur un
 * poste de développement) et quelle que soit l'heure stockée :
 * - une écriture saisie au 01/04/2026 peut être stockée à minuit UTC
 *   (2026-04-01T00:00Z) ou à minuit Paris (2026-03-31T22:00Z) : les deux se
 *   lisent « 01/04/2026 » ici. Les getters locaux d'un serveur en UTC lisaient
 *   la seconde « 31/03/2026 » (FEC) alors que le grand livre affichait le
 *   01/04 (A19) ;
 * - une borne de fin d'exercice saisie « 31/12 » est stockée à minuit : un
 *   filtre `<= fin` excluait une écriture du 31/12 à midi. Les bornes se
 *   calculent donc en jours parisiens entiers, fin EXCLUSIVE au lendemain
 *   00:00 Paris (`< lendemain`) (A17).
 *
 * Tout export comptable (FEC, grand livre CSV/TXT/PDF, états annuels) et toute
 * requête bornée par un exercice passent par ce module.
 */

import { getParisDateParts, PARIS_TIME_ZONE } from "@/lib/paris-date";

export { PARIS_TIME_ZONE };

const offsetFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: PARIS_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Décalage (ms) de l'heure de Paris par rapport à UTC à l'instant `instant`. */
function parisOffsetMs(instant: number): number {
  const parts = offsetFormatter.formatToParts(new Date(instant));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * Instant (UTC) de minuit, heure de Paris, du jour civil `year`-`month`-`day`
 * (mois 1–12). Les débordements (jour 32, mois 13) sont normalisés.
 */
export function parisMidnight(year: number, month: number, day: number): Date {
  const guess = Date.UTC(year, month - 1, day);
  let instant = guess - parisOffsetMs(guess);
  // Second passage : le décalage peut changer entre l'estimation et le
  // résultat (changement d'heure), on recale sur le décalage effectif.
  instant = guess - parisOffsetMs(instant);
  return new Date(instant);
}

/** Année, mois (1–12) et jour comptables (calendrier parisien) de `date`. */
export function getAccountingDateParts(date: Date): { year: number; month: number; day: number } {
  return getParisDateParts(date);
}

/** Début (inclus) du jour comptable de `date` : minuit Paris. */
export function startOfAccountingDay(date: Date): Date {
  const { year, month, day } = getParisDateParts(date);
  return parisMidnight(year, month, day);
}

/** Début du lendemain du jour comptable de `date` : borne de fin EXCLUSIVE. */
export function startOfNextAccountingDay(date: Date): Date {
  const { year, month, day } = getParisDateParts(date);
  return parisMidnight(year, month, day + 1);
}

/** Plage Prisma couvrant des jours comptables entiers : `{ gte, lt }`. */
export type AccountingDateRange = { gte: Date; lt: Date };

/**
 * Plage d'un exercice : du premier jour 00:00 Paris (inclus) au lendemain du
 * dernier jour 00:00 Paris (exclu). Toute la journée de clôture est incluse.
 */
export function fiscalYearDateRange(fiscalYear: { startDate: Date; endDate: Date }): AccountingDateRange {
  return {
    gte: startOfAccountingDay(fiscalYear.startDate),
    lt: startOfNextAccountingDay(fiscalYear.endDate),
  };
}

/** Plage d'une année civile (1er janvier – 31 décembre inclus, Europe/Paris). */
export function calendarYearDateRange(year: number): AccountingDateRange {
  return { gte: parisMidnight(year, 1, 1), lt: parisMidnight(year + 1, 1, 1) };
}

/**
 * Filtre Prisma `FiscalYear` : exercices dont la période couvre le jour
 * comptable de `date` (jour de début et jour de clôture inclus).
 */
export function fiscalYearCoversDateWhere(date: Date): {
  startDate: { lt: Date };
  endDate: { gte: Date };
} {
  return {
    startDate: { lt: startOfNextAccountingDay(date) },
    endDate: { gte: startOfAccountingDay(date) },
  };
}

/** Vrai si le jour comptable de `date` appartient à l'exercice (bornes incluses). */
export function isDateInFiscalYear(date: Date, fiscalYear: { startDate: Date; endDate: Date }): boolean {
  const key = toAccountingDateKey(date);
  return toAccountingDateKey(fiscalYear.startDate) <= key && key <= toAccountingDateKey(fiscalYear.endDate);
}

const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateInputParts(value: string): { year: number; month: number; day: number } | null {
  const match = DATE_INPUT.exec(value.trim());
  if (match) return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : getParisDateParts(parsed);
}

/**
 * Borne de début (incluse) d'un filtre saisi « AAAA-MM-JJ » : minuit Paris du
 * jour saisi. Retourne `null` si la valeur est illisible.
 */
export function dateInputStart(value: string): Date | null {
  const parts = parseDateInputParts(value);
  return parts ? parisMidnight(parts.year, parts.month, parts.day) : null;
}

/**
 * Borne de fin (EXCLUSIVE) d'un filtre saisi « AAAA-MM-JJ » : minuit Paris du
 * lendemain, pour inclure toute la journée saisie. `null` si illisible.
 */
export function dateInputEndExclusive(value: string): Date | null {
  const parts = parseDateInputParts(value);
  return parts ? parisMidnight(parts.year, parts.month, parts.day + 1) : null;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function toValidDate(value: Date | string): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Jour comptable au format AAAA-MM-JJ (comparable lexicographiquement). */
export function toAccountingDateKey(value: Date | string): string {
  const date = toValidDate(value);
  if (!date) return "";
  const { year, month, day } = getParisDateParts(date);
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** Jour comptable au format JJ/MM/AAAA (grand livre, PDF, écrans). */
export function formatAccountingDate(value: Date | string): string {
  const date = toValidDate(value);
  if (!date) return "";
  const { year, month, day } = getParisDateParts(date);
  return `${pad2(day)}/${pad2(month)}/${year}`;
}

/** Jour comptable au format AAAAMMJJ (FEC, arrêté du 29/07/2013). */
export function formatFecDate(value: Date | string): string {
  const date = toValidDate(value);
  if (!date) return "";
  const { year, month, day } = getParisDateParts(date);
  return `${year}${pad2(month)}${pad2(day)}`;
}
