/**
 * Lecture des dates d'un fichier importé (CSV, XLSX, relevé bancaire) — module
 * PUR, isomorphe (audit Codex du 16/12/2026, A236 ; même contrat que la lecture
 * des relevés locataires, A204).
 *
 * Formats acceptés, jour toujours AVANT le mois (usage français) :
 *   « JJ/MM/AAAA », « JJ-MM-AAAA », « JJ.MM.AAAA » (jour et mois sur 1 ou 2
 *   chiffres, même séparateur des deux côtés, heure éventuelle ignorée),
 *   « AAAA-MM-JJ » (ISO, heure éventuelle ignorée), et les dates Excel :
 *   objet `Date` (cellule au format date, lue en UTC comme le fait ExcelJS) ou
 *   numéro de série (nombre de jours depuis le 30/12/1899).
 *
 * Contrôle calendaire réel : le 31/02, le 29/02 d'une année non bissextile, le
 * mois 13 sont refusés (jamais reportés au mois suivant). Une année sur deux
 * chiffres est refusée comme ambiguë. Une cellule vide rend `empty` ; une
 * cellule non vide qu'on ne sait pas lire avec certitude rend `invalid` avec
 * le motif en français.
 */

export type ParsedImportDate =
  | { status: "empty" }
  /** `value` : jour « AAAA-MM-JJ ». */
  | { status: "ok"; value: string }
  | { status: "invalid"; reason: string };

const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

/** Formats attendus, pour les messages d'erreur. */
export const IMPORT_DATE_FORMATS = "JJ/MM/AAAA, JJ-MM-AAAA, JJ.MM.AAAA ou AAAA-MM-JJ";

/** Vrai si (année, mois 1-12, jour) désigne un jour qui existe au calendrier. */
export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || day > 31) return false;
  // Recomposition : le 31/02 deviendrait le 03/03 — jour, mois et année doivent revenir identiques.
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toIsoDay(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function fromParts(year: number, month: number, day: number, shown: string): ParsedImportDate {
  if (!isValidCalendarDate(year, month, day)) {
    return { status: "invalid", reason: `date « ${shown} » invalide : jour inexistant au calendrier` };
  }
  return { status: "ok", value: toIsoDay(year, month, day) };
}

/** Jour d'un objet Date lu en UTC (ExcelJS crée les dates Excel à minuit UTC). */
function fromDateObject(d: Date): ParsedImportDate {
  if (isNaN(d.getTime())) return { status: "invalid", reason: "date Excel illisible" };
  return fromParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.toISOString().slice(0, 10));
}

/**
 * Numéro de série Excel (calendrier 1900) : 1 = 01/01/1900, 61 = 01/03/1900.
 * Le 60 désigne le 29/02/1900, jour qui n'existe pas (erreur historique de
 * Lotus reprise par Excel) : refusé. La partie décimale (heure) est ignorée.
 */
function fromExcelSerial(serial: number): ParsedImportDate {
  if (!Number.isFinite(serial) || serial < 1) {
    return { status: "invalid", reason: `numéro de date Excel « ${serial} » illisible` };
  }
  const days = Math.floor(serial);
  if (days === 60) return { status: "invalid", reason: "date Excel du 29/02/1900 invalide : jour inexistant au calendrier" };
  // Jusqu'au 28/02/1900 (série 59), l'origine est le 31/12/1899 ; ensuite le 30/12/1899.
  const utc = days < 60 ? Date.UTC(1899, 11, 31) + days * 86_400_000 : Date.UTC(1899, 11, 30) + days * 86_400_000;
  const d = new Date(utc);
  const year = d.getUTCFullYear();
  if (year < MIN_YEAR || year > MAX_YEAR) {
    return { status: "invalid", reason: `numéro de date Excel « ${serial} » hors des années ${MIN_YEAR} à ${MAX_YEAR}` };
  }
  return { status: "ok", value: toIsoDay(year, d.getUTCMonth() + 1, d.getUTCDate()) };
}

const ISO_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const FR_RE = /^(\d{1,2})([/\-.])(\d{1,2})\2(\d{4})(?:[ T]\d{1,2}[:h]\d{2}(?::\d{2})?)?$/;
const FR_SHORT_YEAR_RE = /^(\d{1,2})([/\-.])(\d{1,2})\2(\d{2})$/;

/** Lit une date de fichier importé. Voir l'en-tête du module pour les formats. */
export function parseImportDate(raw: unknown): ParsedImportDate {
  if (raw === null || raw === undefined) return { status: "empty" };
  if (raw instanceof Date) return fromDateObject(raw);
  if (typeof raw === "number") return fromExcelSerial(raw);
  if (typeof raw !== "string") return { status: "invalid", reason: "date illisible" };

  const s = raw.replace(/[  ]/g, " ").trim();
  if (!s) return { status: "empty" };

  const iso = s.match(ISO_RE);
  if (iso) return fromParts(Number(iso[1]), Number(iso[2]), Number(iso[3]), s);

  const fr = s.match(FR_RE);
  if (fr) return fromParts(Number(fr[4]), Number(fr[3]), Number(fr[1]), s);

  if (FR_SHORT_YEAR_RE.test(s)) {
    return {
      status: "invalid",
      reason: `date « ${s} » invalide : année sur deux chiffres, ambiguë (attendu ${IMPORT_DATE_FORMATS})`,
    };
  }

  return { status: "invalid", reason: `date « ${s} » invalide : format non reconnu (attendu ${IMPORT_DATE_FORMATS})` };
}
