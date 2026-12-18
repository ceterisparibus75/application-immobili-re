/**
 * Lecture des saisies du simulateur d'indexation (fiche bail) — module PUR,
 * sans dépendance serveur (importé par le composant client).
 *
 * Audit du 16/12/2026 (A442) : « 4,5 % » et « 1 500,00 » étaient transmis
 * comme nuls et le calcul repartait des valeurs par défaut sans le dire.
 * Désormais :
 *  - champ vide → `{ status: "empty" }` : valeur par défaut, voulue ;
 *  - saisie lisible au format français ou anglais → `{ status: "ok" }` ;
 *  - saisie illisible → `{ status: "invalid", message }` : JAMAIS de repli
 *    silencieux, le simulateur affiche le message et garde la dernière
 *    simulation calculée.
 */

import { parseImportAmount } from "@/lib/import-amount";

export type ParsedSimulationInput =
  | { status: "empty" }
  | { status: "ok"; value: number }
  | { status: "invalid"; message: string };

/** Espaces ordinaires, insécables (U+00A0) et fines insécables (U+202F). */
const SP = "[\\s\\u00a0\\u202f]";
const EDGE_SPACES = new RegExp(`^${SP}+|${SP}+$`, "g");
const PERCENT_SIGN = new RegExp(`${SP}*%$`);
const SIGN_SPACES = new RegExp(`^([+-])${SP}+`);

/**
 * Pourcentage saisi : « 4,5 », « 4.5 », « 4,5 % », « +4,5% », « -1,2 % »,
 * « −1,2 » (signe moins typographique), espaces insécables tolérés en tête, en
 * fin, après le signe et avant « % ». Quatre décimales au plus ; ni séparateur
 * de milliers ni espace entre les chiffres (« 1 000 » est refusé).
 */
export function parseSimulationPercent(raw: string, label = "La variation"): ParsedSimulationInput {
  let s = raw.replace(/−/g, "-").replace(EDGE_SPACES, "");
  if (s === "") return { status: "empty" };
  s = s.replace(PERCENT_SIGN, "").replace(SIGN_SPACES, "$1");
  const match = /^([+-]?)(\d+(?:[.,]\d{1,4})?|[.,]\d{1,4})$/.exec(s);
  if (!match) {
    return {
      status: "invalid",
      message: `${label} « ${raw.trim()} » est illisible : saisissez un pourcentage comme 4,5 ou 4,5 %.`,
    };
  }
  const value = Number(match[2].replace(",", "."));
  if (!Number.isFinite(value)) {
    return { status: "invalid", message: `${label} « ${raw.trim()} » est illisible.` };
  }
  return { status: "ok", value: match[1] === "-" && value !== 0 ? -value : value };
}

/**
 * Montant saisi en euros : « 1 500,00 », « 1500,00 », « 1 500 € », « 1500.5 »,
 * espaces insécables tolérés (même lecture que les imports, `parseImportAmount`).
 * Montant nul ou négatif refusé.
 */
export function parseSimulationAmount(raw: string, label = "La valeur locative"): ParsedSimulationInput {
  const parsed = parseImportAmount(raw);
  if (parsed.status === "empty") return { status: "empty" };
  if (parsed.status === "invalid") {
    return {
      status: "invalid",
      message: `${label} « ${raw.trim()} » est illisible : saisissez un montant comme 1 500 ou 1 500,00.`,
    };
  }
  if (parsed.cents <= 0) {
    return { status: "invalid", message: `${label} doit être un montant positif.` };
  }
  return { status: "ok", value: parsed.cents / 100 };
}
