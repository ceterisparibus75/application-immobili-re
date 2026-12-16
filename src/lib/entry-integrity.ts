/**
 * Conformité d'une écriture, écriture par écriture (audit externe du 16/12/2026,
 * A294 et A295).
 *
 * Règle unique, en centimes entiers et SANS tolérance (`money-cents.ts`), lue à
 * la validation (unitaire et groupée), par la liste de contrôle de clôture et
 * par l'export FEC. Une écriture conforme ici ne produit aucune anomalie
 * bloquante de montants dans le FEC :
 * - au moins une ligne ;
 * - aucun débit ni crédit négatif ;
 * - chaque ligne porte un débit OU un crédit (pas les deux, pas aucun) ;
 * - total des débits = total des crédits, au centime.
 *
 * A294 : deux écritures déséquilibrées en sens inverse (100 / 105 et 205 / 200)
 * se compensaient dans le total de l'exercice ; la clôture passait puis le FEC
 * restait bloqué. A295 : 10,00 € contre 10,01 € passait la validation groupée
 * et le FEC (`Math.abs(a - b) > 0.01` sur des nombres flottants).
 *
 * Règle UNIQUE (relecture adverse du 16/12/2026) : `assertBalancedEntry`
 * (`journal-balance.ts`, toute création d'écriture) applique la même
 * classification des lignes (`lineAmountProblem`) et le même équilibre en
 * centimes ; elle exige en plus, à la création, au moins deux lignes et un
 * total non nul. Vérifié sur les écritures automatiques (factures et
 * règlements, rapprochements dont emprunts et honoraires d'agence, à-nouveaux,
 * TVA, lettrage, reclassement, immobilisations, factures fournisseurs) :
 * toutes écartent déjà les montants nuls et ne portent qu'un sens par ligne.
 *
 * Module pur, sans dépendance serveur.
 */

import { toCents } from "@/lib/money-cents";

export type EntryIntegrityLine = {
  debit: number;
  credit: number;
};

export type EntryIntegrityReport = {
  debitCents: number;
  creditCents: number;
  /** Motifs de non-conformité, en français ; vide si l'écriture est conforme. */
  problems: string[];
};

function formatEuros(cents: number): string {
  const sign = cents < 0 ? "−" : "";
  return `${sign}${(Math.abs(cents) / 100).toFixed(2).replace(".", ",")} €`;
}

export type LineAmountProblem = "negative" | "both" | "empty";

/** Classification d'une ligne en centimes (règle unique, création comprise). */
export function lineAmountProblem(debitCents: number, creditCents: number): LineAmountProblem | null {
  if (debitCents < 0 || creditCents < 0) return "negative";
  if (debitCents !== 0 && creditCents !== 0) return "both";
  if (debitCents === 0 && creditCents === 0) return "empty";
  return null;
}

/** Contrôle d'une écriture (ses lignes), en centimes entiers. */
export function checkEntryIntegrity(lines: readonly EntryIntegrityLine[]): EntryIntegrityReport {
  let debitCents = 0;
  let creditCents = 0;
  let negative = false;
  let both = false;
  let empty = false;
  for (const line of lines) {
    const debit = toCents(line.debit ?? 0);
    const credit = toCents(line.credit ?? 0);
    const problem = lineAmountProblem(debit, credit);
    if (problem === "negative") negative = true;
    if (problem === "both") both = true;
    if (problem === "empty") empty = true;
    debitCents += debit;
    creditCents += credit;
  }
  const problems: string[] = [];
  if (lines.length === 0) problems.push("écriture sans lignes");
  if (negative) problems.push("montant négatif");
  if (both) problems.push("ligne portant un débit et un crédit");
  if (empty) problems.push("ligne sans montant");
  if (lines.length > 0 && debitCents !== creditCents) {
    problems.push(
      `déséquilibrée (débit ${formatEuros(debitCents)}, crédit ${formatEuros(creditCents)}, écart ${formatEuros(Math.abs(debitCents - creditCents))})`
    );
  }
  return { debitCents, creditCents, problems };
}

/**
 * Message d'erreur prêt à afficher si l'écriture n'est pas conforme, sinon null.
 * `subject` : désignation de l'écriture (ex. « L'écriture FAC-001 »).
 */
export function entryIntegrityError(
  lines: readonly EntryIntegrityLine[],
  subject = "L'écriture"
): string | null {
  const { problems } = checkEntryIntegrity(lines);
  if (problems.length === 0) return null;
  return `${subject} ne peut pas être validée : ${problems.join(", ")}.`;
}

export type EntryIntegrityIssue = EntryIntegrityReport & { entryId: string };

/**
 * Regroupe des lignes par écriture et renvoie les écritures non conformes.
 * `entryIds` : écritures à contrôler (y compris celles sans aucune ligne).
 */
export function findNonCompliantEntries(
  entryIds: readonly string[],
  lines: ReadonlyArray<EntryIntegrityLine & { journalEntryId: string }>
): EntryIntegrityIssue[] {
  const byEntry = new Map<string, EntryIntegrityLine[]>();
  for (const id of entryIds) byEntry.set(id, []);
  for (const line of lines) {
    const bucket = byEntry.get(line.journalEntryId);
    if (bucket) bucket.push(line);
    else byEntry.set(line.journalEntryId, [line]);
  }
  const issues: EntryIntegrityIssue[] = [];
  for (const [entryId, entryLines] of byEntry) {
    const report = checkEntryIntegrity(entryLines);
    if (report.problems.length > 0) issues.push({ entryId, ...report });
  }
  return issues;
}
