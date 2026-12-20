/**
 * Masquage des IBAN dans un texte libre (revue de sécurité du 20/12/2026) : le texte
 * extrait des documents (`Document.fullText`) et les lectures de l'IA (résumé,
 * étiquettes, métadonnées) ne gardent jamais un IBAN entier : « FR76 •••• 0189 ».
 * Le fichier d'origine n'est pas modifié (il reste lisible par les membres qui y ont
 * accès).
 *
 * Reconnaissance (relecture du 20/12/2026) : deux lettres de pays + deux chiffres, puis
 * les caractères suivants, séparés ou non par une espace, un retour à la ligne, une
 * tabulation, un tiret ou un point (IBAN coupé en fin de ligne d'un PDF), majuscules ou
 * minuscules. La longueur retenue est celle de l'IBAN du pays (registre ISO 13616) :
 * le mot qui suit n'est jamais avalé. Masqué si la clé de contrôle (modulo 97) est
 * juste, ou si le mot « IBAN » le précède de peu (IBAN mal lu). Sans dépendance.
 */

/** Longueur de l'IBAN par pays (registre SWIFT ISO 13616). */
export const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28,
  CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18,
  FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22,
  IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20,
  LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15,
  PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19,
  SK: 24, SM: 27, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

const MAX_IBAN_LENGTH = 34;
const START = /(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}/g;
const SEPARATOR = /[\s.\-\u00A0]/;
const ALNUM = /[A-Za-z0-9]/;

/** Clé de contrôle ISO 13616 : (BBAN + pays + clé) modulo 97 = 1. */
export function hasValidIbanChecksum(value: string): boolean {
  const iban = value.replace(/[\s.\-\u00A0]/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /[A-Z]/.test(char) ? String(char.charCodeAt(0) - 55) : char;
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

/**
 * Positions (dans le texte) des caractères alphanumériques qui suivent `start`, au plus
 * `max`, séparés par au plus deux séparateurs consécutifs.
 */
function collectRun(text: string, start: number, max: number): number[] {
  const positions: number[] = [];
  let i = start;
  let separators = 0;
  while (i < text.length && positions.length < max) {
    const char = text[i];
    if (ALNUM.test(char)) {
      positions.push(i);
      separators = 0;
    } else if (SEPARATOR.test(char) && separators < 2 && positions.length > 0) {
      separators++;
    } else {
      break;
    }
    i++;
  }
  return positions;
}

function maskedForm(text: string, positions: number[]): string {
  const compact = positions.map((p) => text[p]).join("").toUpperCase();
  return `${compact.slice(0, 4)} •••• ${compact.slice(-4)}`;
}

/** Remplace chaque IBAN du texte par sa forme masquée ; texte inchangé sinon. */
export function maskIbansInText(text: string): string;
export function maskIbansInText(text: string | null): string | null;
export function maskIbansInText(text: string | null): string | null {
  if (!text) return text;
  let out = "";
  let cursor = 0;
  START.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = START.exec(text))) {
    const start = match.index;
    if (start < cursor) continue;
    const run = collectRun(text, start, MAX_IBAN_LENGTH);
    const country = text.slice(start, start + 2).toUpperCase();
    const expected = IBAN_LENGTHS[country];
    const keyword = /IBAN/i.test(text.slice(Math.max(0, start - 20), start));
    let positions: number[] | null = null;
    if (expected && run.length >= expected) {
      const candidate = run.slice(0, expected);
      const compact = candidate.map((p) => text[p]).join("");
      if (hasValidIbanChecksum(compact) || keyword) positions = candidate;
    } else if (keyword && run.length >= 15) {
      positions = run;
    }
    if (!positions) continue;
    const end = positions[positions.length - 1] + 1;
    out += text.slice(cursor, start) + maskedForm(text, positions);
    cursor = end;
    START.lastIndex = end;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}

/** Même masquage sur toutes les chaînes d'une valeur JSON (métadonnées de l'IA). */
export function maskIbansInJson<T>(value: T): T {
  if (typeof value === "string") return maskIbansInText(value) as T;
  if (Array.isArray(value)) return value.map((item) => maskIbansInJson(item)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskIbansInJson(v)])) as T;
  }
  return value;
}
