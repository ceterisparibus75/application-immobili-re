/**
 * Préremplissage du formulaire « Nouvel immeuble » à partir de la lecture de
 * l'acte d'acquisition par l'IA (`/api/buildings/analyze-pdf`).
 *
 * L'IA rend en principe des nombres, mais peut rendre du texte (« 350 000,00 € »,
 * « 1 250,50 m² ») ou une date au format français. Chaque valeur est convertie
 * en saisie lisible par `parseNumberInput` (virgule décimale, sans séparateur
 * de milliers) ; une valeur illisible ou hors bornes est laissée vide plutôt
 * que d'être reprise telle quelle et de bloquer l'envoi.
 */
import { parseNumberInput } from "@/lib/number-input";

export interface BuildingPdfAnalysis {
  name?: unknown;
  addressLine1?: unknown;
  addressLine2?: unknown;
  city?: unknown;
  postalCode?: unknown;
  buildingType?: unknown;
  yearBuilt?: unknown;
  totalArea?: unknown;
  acquisitionPrice?: unknown;
  acquisitionDate?: unknown;
  description?: unknown;
}

/** Valeurs à reprendre dans le formulaire (chaînes de saisie, absentes si non lues). */
export interface BuildingPrefill {
  name?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  postalCode?: string;
  buildingType?: string;
  yearBuilt?: string;
  totalArea?: string;
  acquisitionPrice?: string;
  acquisitionDate?: string;
  description?: string;
  netBookValue?: string;
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const s = String(value).trim();
  return s === "" || s.toLowerCase() === "null" ? undefined : s;
}

/** Nombre lu par l'IA (nombre ou texte « 350 000,00 € ») ; `null` si illisible. */
export function parseAiNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/€|eur(os?)?|m²|m2/gi, "");
  const parsed = parseNumberInput(cleaned);
  return parsed === null || Number.isNaN(parsed) ? null : parsed;
}

/** Nombre → saisie du formulaire (virgule décimale, sans séparateur de milliers). */
function toInput(value: number): string {
  return String(value).replace(".", ",");
}

/** Date lue par l'IA (AAAA-MM-JJ ou JJ/MM/AAAA) → valeur d'un champ `type="date"`. */
export function parseAiDate(value: unknown): string | undefined {
  const s = text(value);
  if (!s) return undefined;
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const fr = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (iso) {
    [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  } else if (fr) {
    [d, m, y] = [Number(fr[1]), Number(fr[2]), Number(fr[3])];
  } else {
    return undefined;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return undefined;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function buildingPrefillFromAnalysis(
  data: BuildingPdfAnalysis,
  validBuildingTypes: readonly string[],
  now: Date = new Date(),
): BuildingPrefill {
  const prefill: BuildingPrefill = {};
  prefill.name = text(data.name);
  prefill.addressLine1 = text(data.addressLine1);
  prefill.addressLine2 = text(data.addressLine2);
  prefill.city = text(data.city);
  prefill.description = text(data.description);

  const postalCode = text(data.postalCode)?.replace(/\s/g, "");
  if (postalCode && /^\d{5}$/.test(postalCode)) prefill.postalCode = postalCode;

  const buildingType = text(data.buildingType);
  if (buildingType && validBuildingTypes.includes(buildingType)) prefill.buildingType = buildingType;

  // Mêmes bornes que le contrôle à l'envoi (entier entre 1800 et l'année en cours).
  const year = parseAiNumber(data.yearBuilt);
  if (year !== null && Number.isInteger(year) && year >= 1800 && year <= now.getFullYear()) {
    prefill.yearBuilt = String(year);
  }

  const area = parseAiNumber(data.totalArea);
  if (area !== null && area > 0) prefill.totalArea = toInput(area);

  const price = parseAiNumber(data.acquisitionPrice);
  if (price !== null && price > 0) {
    prefill.acquisitionPrice = toInput(price);
    // Prix d'acquisition repris comme valeur comptable nette faute d'autre information.
    prefill.netBookValue = toInput(price);
  }

  prefill.acquisitionDate = parseAiDate(data.acquisitionDate);

  for (const key of Object.keys(prefill) as (keyof BuildingPrefill)[]) {
    if (prefill[key] === undefined) delete prefill[key];
  }
  return prefill;
}
