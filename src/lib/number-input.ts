/**
 * Saisie numérique des formulaires : le champ garde la chaîne tapée (vide
 * possible, virgule décimale acceptée) et la conversion n'a lieu qu'à l'envoi.
 * Remplace les `parseInt(e.target.value) || 1` qui corrigeaient la saisie
 * pendant la frappe (impossible d'effacer un champ pour retaper une valeur).
 */

/** Retire les espaces (y compris insécables) et remplace la virgule par un point. */
export function normalizeNumberInput(raw: string): string {
  return raw.trim().replace(/[\s  ]/g, "").replace(",", ".");
}

/**
 * Convertit la saisie en nombre. Renvoie `null` si le champ est vide et `NaN`
 * si la saisie n'est pas un nombre (« 12a », « 1,2,3 »).
 */
export function parseNumberInput(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : Number.NaN;
  const normalized = normalizeNumberInput(raw);
  if (normalized === "") return null;
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

/**
 * Borne affichée dans un message au format français : virgule décimale
 * (« 0,01 ») et séparateur de milliers à partir de 10 000 seulement
 * (« 12 500 », mais « 1800 » pour une année).
 */
export function formatNumberBound(value: number | bigint): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  return new Intl.NumberFormat("fr-FR", {
    maximumFractionDigits: 20,
    useGrouping: Math.abs(n) >= 10_000,
  }).format(n);
}

export interface NumberFieldRule {
  /** Identifiant du champ (attribut `id`), pour `aria-invalid` et le focus. */
  id: string;
  /** Libellé lisible, repris dans le message d'erreur. */
  label: string;
  value: string;
  required?: boolean;
  integer?: boolean;
  min?: number;
  max?: number;
}

export interface NumberFieldError {
  id: string;
  message: string;
}

/** Contrôle une saisie numérique ; renvoie l'erreur (avec le champ fautif) ou `null`. */
export function checkNumberField(rule: NumberFieldRule): NumberFieldError | null {
  const value = parseNumberInput(rule.value);
  if (value === null) {
    return rule.required ? { id: rule.id, message: `${rule.label} : champ obligatoire.` } : null;
  }
  if (Number.isNaN(value)) {
    return { id: rule.id, message: `${rule.label} : saisissez un nombre (ex. 12 ou 12,5).` };
  }
  if (rule.integer && !Number.isInteger(value)) {
    return { id: rule.id, message: `${rule.label} : saisissez un nombre entier.` };
  }
  if (rule.min !== undefined && value < rule.min) {
    return { id: rule.id, message: `${rule.label} : la valeur doit être au moins ${formatNumberBound(rule.min)}.` };
  }
  if (rule.max !== undefined && value > rule.max) {
    return { id: rule.id, message: `${rule.label} : la valeur doit être au plus ${formatNumberBound(rule.max)}.` };
  }
  return null;
}

/** Contrôle plusieurs champs dans l'ordre et renvoie la première erreur. */
export function checkNumberFields(rules: NumberFieldRule[]): NumberFieldError | null {
  for (const rule of rules) {
    const err = checkNumberField(rule);
    if (err) return err;
  }
  return null;
}

/** Conversion à l'envoi d'un champ déjà contrôlé : vide ou invalide → valeur par défaut. */
export function numberOr(raw: string | number, fallback: number): number {
  const value = parseNumberInput(raw);
  return value === null || Number.isNaN(value) ? fallback : value;
}

/** Conversion à l'envoi d'un champ facultatif : vide ou invalide → `null`. */
export function numberOrNull(raw: string | number): number | null {
  const value = parseNumberInput(raw);
  return value === null || Number.isNaN(value) ? null : value;
}
