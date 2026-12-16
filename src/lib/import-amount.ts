/**
 * Lecture des montants d'un fichier importé (CSV, TSV, export d'un ancien
 * logiciel) — module PUR, isomorphe (audit Codex du 16/12/2026, A203).
 *
 * Résultat en CENTIMES ENTIERS, calculés sur la chaîne (jamais par un Float
 * intermédiaire). Formats acceptés :
 *   « 1 200,50 », « 1.200,50 », « 1,200.50 », « 1200.50 », « 1200,5 »,
 *   « -1 200,50 », « +12 », « 1 200,50 € », « EUR 12 », espaces insécables
 *   (U+00A0, U+202F), signe moins typographique (U+2212), montant entre
 *   parenthèses « (1 200,50) » = négatif, signe moins final « 1200,50- ».
 *   Un seul symbole monétaire (« € », « EUR »), au début ou à la fin.
 *
 * Une cellule vide rend `{ status: "empty" }`. Une cellule non vide qu'on ne
 * sait pas lire avec certitude rend `{ status: "invalid" }` — JAMAIS zéro :
 *   - plus de deux décimales (« 12,345 ») ;
 *   - séparateurs de milliers mal placés (« 1.20.0 ») ;
 *   - « 1.200 » ou « 1,200 » seuls (trois chiffres après l'unique séparateur :
 *     mille deux cents ou un virgule deux ? ambigu, donc refusé) ;
 *   - texte (« abc », « 12a ») ;
 *   - signes combinés (« (-125,00) », « (125,00-) », « -125- ») et symbole
 *     monétaire au milieu ou répété (« 1€25 », « €125€ ») — contre-audit A235.
 */

export type ParsedImportAmount =
  | { status: "empty" }
  | { status: "ok"; cents: number }
  | { status: "invalid" };

const SPACES = /[\s    ']/g;

function digitsToCents(intPart: string, decPart: string): number | null {
  if (!/^\d+$/.test(intPart) || !/^\d{0,2}$/.test(decPart)) return null;
  const cents = Number(intPart) * 100 + Number((decPart + "00").slice(0, 2));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Vrai si `value` est un entier groupé par milliers : « 1 », « 12 », « 1.200 », « 12.345.678 ». */
function isGrouped(value: string, separator: "." | ","): boolean {
  const groups = value.split(separator);
  if (groups.length === 1) return /^\d+$/.test(value);
  return /^\d{1,3}$/.test(groups[0]) && groups.slice(1).every((g) => /^\d{3}$/.test(g));
}

export function parseImportAmount(raw: unknown): ParsedImportAmount {
  if (raw === null || raw === undefined) return { status: "empty" };
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { status: "invalid" };
    const cents = Math.round(raw * 100);
    // Un nombre avec plus de deux décimales significatives n'est pas un montant.
    if (Math.abs(raw * 100 - cents) > 1e-6) return { status: "invalid" };
    return { status: "ok", cents: cents === 0 ? 0 : cents };
  }
  if (typeof raw !== "string") return { status: "invalid" };

  let s = raw.replace(SPACES, "").replace(/−/g, "-");
  if (!s) return { status: "empty" };

  // Symbole monétaire : UN SEUL, au début ou à la fin (hors parenthèses, ou
  // dedans), jamais au milieu du nombre (« 1€25 » refusé, contre-audit A235).
  let currencySeen = false;
  const stripCurrency = (value: string): string => {
    if (currencySeen) return value;
    const match = /^(?:€|EUR)/i.exec(value) ?? /(?:€|EUR)$/i.exec(value);
    if (!match) return value;
    currencySeen = true;
    return match.index === 0 ? value.slice(match[0].length) : value.slice(0, match.index);
  };
  s = stripCurrency(s);
  if (!s) return { status: "invalid" };

  // Un seul marqueur de signe : parenthèses OU « - »/« + » en tête OU « - »
  // final. Les combinaisons (« (-125,00) », « (125,00-) », « -125- ») sont
  // illisibles (contre-audit A235).
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = stripCurrency(s.slice(1, -1));
    if (/^[+-]|-$/.test(s)) return { status: "invalid" };
  } else {
    if (s.startsWith("-") || s.startsWith("+")) {
      negative = s.startsWith("-");
      s = s.slice(1);
    } else if (s.endsWith("-")) {
      negative = true;
      s = s.slice(0, -1);
    }
    s = stripCurrency(s);
  }
  if (!/^\d[\d.,]*$/.test(s) && !/^[.,]\d{1,2}$/.test(s)) return { status: "invalid" };

  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  let cents: number | null = null;

  if (lastComma >= 0 && lastDot >= 0) {
    // Les deux séparateurs : le dernier est la virgule décimale, l'autre groupe les milliers.
    const decimalSep = lastComma > lastDot ? "," : ".";
    const groupSep = decimalSep === "," ? "." : ",";
    const idx = s.lastIndexOf(decimalSep);
    const intPart = s.slice(0, idx);
    const decPart = s.slice(idx + 1);
    if (intPart.includes(decimalSep) || !isGrouped(intPart, groupSep)) return { status: "invalid" };
    cents = digitsToCents(intPart.split(groupSep).join(""), decPart);
  } else if (lastComma >= 0 || lastDot >= 0) {
    const sep = lastComma >= 0 ? "," : ".";
    const parts = s.split(sep);
    if (parts.length === 2) {
      const [intPart, decPart] = parts;
      // « 1.200 » / « 1,200 » : trois chiffres après l'unique séparateur — ambigu.
      if (decPart.length > 2) return { status: "invalid" };
      cents = digitsToCents(intPart || "0", decPart);
    } else {
      // Plusieurs occurrences du même séparateur : milliers uniquement (« 1.200.000 »).
      if (!isGrouped(s, sep)) return { status: "invalid" };
      cents = digitsToCents(parts.join(""), "");
    }
  } else {
    cents = digitsToCents(s, "");
  }

  if (cents === null) return { status: "invalid" };
  return { status: "ok", cents: negative && cents !== 0 ? -cents : cents };
}
