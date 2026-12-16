// Préfixe des numéros de bail (décision du propriétaire du 17/12/2026).
//
// Chaque société a son propre préfixe : PRÉFIXE-AAAA-NNNN. Le préfixe se règle
// dans « Modifier la société » (carte « Numérotation des baux », rôle
// ADMIN_SOCIETE). Tant qu'il n'est pas réglé, il est dérivé du nom de la
// société (`deriveLeasePrefix`), et « BAIL » seulement si le nom ne donne rien.
//
// Module pur (aucun accès à la base) : utilisé par le formulaire, l'action
// serveur et l'attribution atomique (`src/lib/lease-numbering.ts`).

import { z } from "zod";

/** Préfixe par défaut quand le nom de la société ne donne aucun préfixe valable. */
export const DEFAULT_LEASE_PREFIX = "BAIL";

/** 2 à 10 caractères, majuscules A–Z et chiffres, sans espace ni tiret. */
export const LEASE_PREFIX_PATTERN = /^[A-Z0-9]{2,10}$/;

export const LEASE_PREFIX_ERROR =
  "Le préfixe doit compter de 2 à 10 caractères : lettres majuscules (A à Z) et chiffres, sans espace, tiret ni accent.";

/** Validation commune au formulaire et au serveur. */
export const leasePrefixSchema = z.string().regex(LEASE_PREFIX_PATTERN, LEASE_PREFIX_ERROR);

export const updateLeasePrefixSchema = z.object({
  societyId: z.string().min(1),
  leasePrefix: leasePrefixSchema,
});

export type UpdateLeasePrefixInput = z.infer<typeof updateLeasePrefixSchema>;

/** Message d'erreur du préfixe saisi, ou null s'il est valable. */
export function leasePrefixError(value: string): string | null {
  return leasePrefixSchema.safeParse(value).success ? null : LEASE_PREFIX_ERROR;
}

/** Saisie normalisée au fil de la frappe : majuscules sans accents, seuls A–Z et 0–9 gardés, 10 au plus. */
export function normalizeLeasePrefixInput(value: string): string {
  return stripAccents(value).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
}

/** Formes juridiques retirées du nom avant de prendre les initiales. */
export const LEGAL_FORM_WORDS: ReadonlySet<string> = new Set([
  "SCI", "SARL", "SAS", "SASU", "EURL", "SA", "SNC", "SCPI", "SC", "SCA", "SCS", "SCP", "SCM",
  "SCEA", "SELARL", "SELAS", "SELAFA", "SEL", "SEM", "GIE", "GFA", "GFV", "EARL", "EI", "EIRL",
  "SPFPL", "SCIC", "SCOP", "OPCI", "SIIC",
]);

/** Mots vides retirés du nom (« l' » et « d' » donnent les mots L et D). */
export const STOP_WORDS: ReadonlySet<string> = new Set(["DE", "DU", "DES", "LA", "LE", "LES", "L", "D", "ET"]);

function stripAccents(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/Œ/g, "OE").replace(/œ/g, "oe").replace(/Æ/g, "AE").replace(/æ/g, "ae");
}

/**
 * Préfixe proposé à partir du nom de la société. Règle :
 *  1. accents retirés, majuscules ; points supprimés (« S.C.I. » = « SCI ») ;
 *  2. découpage en mots sur tout autre caractère que A–Z et 0–9 (espace,
 *     apostrophe, tiret, « & »…) ;
 *  3. formes juridiques (`LEGAL_FORM_WORDS`) et mots vides (`STOP_WORDS`) retirés ;
 *  4. au moins deux mots restants : leurs initiales, 10 au plus
 *     (« MTG Holding » → « MH ») ; un seul mot : ses 3 premiers caractères
 *     (« SCI Les Orchidées » → « ORC ») ;
 *  5. résultat de moins de 2 caractères ou aucun mot restant : null (le
 *     numéro prend alors « BAIL »).
 */
export function deriveLeasePrefix(societyName: string | null | undefined): string | null {
  if (!societyName) return null;
  const words = stripAccents(societyName)
    .toUpperCase()
    .replace(/\./g, "")
    .split(/[^A-Z0-9]+/)
    .filter((word) => word.length > 0 && !LEGAL_FORM_WORDS.has(word) && !STOP_WORDS.has(word));
  if (words.length === 0) return null;
  const prefix = words.length === 1 ? words[0].slice(0, 3) : words.map((word) => word[0]).join("").slice(0, 10);
  return LEASE_PREFIX_PATTERN.test(prefix) ? prefix : null;
}

/** Préfixe utilisé : celui réglé pour la société, sinon le préfixe dérivé du nom, sinon « BAIL ». */
export function effectiveLeasePrefix(leasePrefix: string | null | undefined, societyName: string | null | undefined): string {
  const saved = leasePrefix?.trim().toUpperCase();
  if (saved) return saved;
  return deriveLeasePrefix(societyName) ?? DEFAULT_LEASE_PREFIX;
}

/**
 * Prochaine valeur du compteur : +1 dans l'année du compteur, 1 au changement
 * d'année. Même règle que l'instruction SQL d'attribution (`lease-numbering.ts`).
 * Le compteur est par société et par année, pas par préfixe.
 */
export function nextLeaseSequenceValue(
  counter: { nextLeaseNumber: number | null; leaseNumberYear: number | null },
  year: number,
): number {
  return counter.leaseNumberYear === year ? (counter.nextLeaseNumber ?? 0) + 1 : 1;
}

/** Format affiché : PRÉFIXE-AAAA-NNNN. */
export function formatLeaseNumber(prefix: string, year: number, value: number): string {
  return `${prefix}-${year}-${String(value).padStart(4, "0")}`;
}

/** Aperçu « Prochain bail » pour le préfixe saisi (sans rien attribuer). */
export function previewNextLeaseNumber(
  prefix: string,
  counter: { nextLeaseNumber: number | null; leaseNumberYear: number | null },
  now: Date = new Date(),
): string {
  const year = now.getFullYear();
  return formatLeaseNumber(prefix, year, nextLeaseSequenceValue(counter, year));
}
