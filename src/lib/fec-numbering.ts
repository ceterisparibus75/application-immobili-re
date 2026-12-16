/**
 * Helpers purs pour la numérotation FEC. Isolés du fichier server action
 * `accounting-fec-numbering.ts` parce que Next.js 16 interdit les exports
 * non-async dans un fichier `"use server"`.
 */

import { isAccountingJournalType, normalizeAccountingJournalType } from "@/lib/accounting-journals";

export const FEC_NUM_WIDTH = 8;

/**
 * Formate un numéro de séquence en EcritureNum FEC : chaîne numérique
 * zéro-paddée sur 8 chiffres (ex: 1 → "00000001", 42 → "00000042").
 */
export function formatFecEcritureNum(sequence: number): string {
  return String(sequence).padStart(FEC_NUM_WIDTH, "0");
}

/**
 * Ordre de numérotation des écritures d'un exercice (relecture adverse du
 * 16/12/2026, A6), selon l'article A47 A-1 du livre des procédures fiscales
 * (VII, 1° et 3°, lu sur Légifrance le 16/12/2026) : « les écritures sont
 * classées par ordre chronologique de validation » et « les premiers numéros
 * d'écritures comptables du fichier correspondent aux écritures de reprise des
 * soldes de l'exercice antérieur ».
 * 1. écritures du journal des à-nouveaux (AN, codes anciens compris) ;
 * 2. puis toutes les autres ;
 * chaque groupe trié par date de validation (`validatedAt`), à défaut date
 * comptable, puis date comptable, date de création et identifiant (ordre
 * total, reproductible).
 */
export type FecNumberingCandidate = {
  id: string;
  journalType: string;
  validatedAt: Date | null;
  entryDate: Date;
  createdAt: Date | null;
};

function isOpeningJournal(journalType: string): boolean {
  return isAccountingJournalType(journalType) && normalizeAccountingJournalType(journalType) === "AN";
}

/** Horodatage d'une date éventuellement absente (données anciennes). */
function time(date: Date | null | undefined): number {
  return date instanceof Date ? date.getTime() : 0;
}

/** Ordre sans départage final : utilisé par un tri stable (export provisoire). */
export function compareFecNumberingKeys(
  a: Omit<FecNumberingCandidate, "id">,
  b: Omit<FecNumberingCandidate, "id">
): number {
  const groupA = isOpeningJournal(a.journalType) ? 0 : 1;
  const groupB = isOpeningJournal(b.journalType) ? 0 : 1;
  if (groupA !== groupB) return groupA - groupB;
  const validA = time(a.validatedAt ?? a.entryDate);
  const validB = time(b.validatedAt ?? b.entryDate);
  if (validA !== validB) return validA - validB;
  const dateDiff = time(a.entryDate) - time(b.entryDate);
  if (dateDiff !== 0) return dateDiff;
  return time(a.createdAt) - time(b.createdAt);
}

/** Ordre total de numérotation : clés ci-dessus puis identifiant. */
export function compareForFecNumbering(a: FecNumberingCandidate, b: FecNumberingCandidate): number {
  return compareFecNumberingKeys(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
