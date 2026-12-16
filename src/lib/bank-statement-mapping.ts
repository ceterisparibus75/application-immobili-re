/**
 * Lecture des lignes d'un relevé bancaire CSV / XLSX selon le choix des colonnes
 * (écran « Importer un relevé », `banque/[id]/_components/import-statement.tsx`) —
 * module PUR, isomorphe (dernier lot, 17/12/2026).
 *
 * Mêmes règles que l'import des relevés locataires :
 *  - montants lus par `parseImportAmount` (centimes entiers calculés sur la chaîne) :
 *    une cellule non vide illisible met la ligne EN ERREUR, jamais zéro ni ligne
 *    ignorée sans message ;
 *  - dates contrôlées au calendrier (`parseStatementDate`, sur `isValidCalendarDate`) :
 *    le 31/02 est refusé ;
 *  - ligne entièrement vide : ignorée ; montant nul : ignorée et comptée.
 * Les lignes en erreur ne sont jamais envoyées : l'écran bloque l'import tant que
 * l'utilisateur n'a pas confirmé explicitement les écarter.
 */
import { parseImportAmount } from "@/lib/import-amount";
import { parseStatementDate, type StatementImportRow } from "@/lib/bank-statement-import";

export type StatementColumnMapping = {
  date: string;
  amount: string;
  label: string;
  reference: string;
  /** Débit / crédit dans deux colonnes séparées */
  debit: string;
  credit: string;
  amountMode: "single" | "split";
};

export type StatementRowError = { line: number; reason: string };

export type MappedStatementRows = {
  rows: Array<StatementImportRow & { line: number }>;
  errors: StatementRowError[];
  /** Lignes entièrement vides (aucune date, aucun libellé, aucun montant) */
  ignoredBlank: number;
  /** Lignes au montant nul */
  ignoredZero: number;
};

const cell = (row: Record<string, string>, column: string): string =>
  column ? String(row[column] ?? "").trim() : "";

type AmountReading = { cents: number } | { error: string } | { blank: true };

function readSingle(raw: string): AmountReading {
  const parsed = parseImportAmount(raw);
  if (parsed.status === "empty") return { error: "montant absent" };
  if (parsed.status === "invalid") return { error: `montant « ${raw} » illisible` };
  return { cents: parsed.cents };
}

function readSplit(debitRaw: string, creditRaw: string): AmountReading {
  const debit = parseImportAmount(debitRaw);
  const credit = parseImportAmount(creditRaw);
  const problems: string[] = [];
  if (debit.status === "invalid") problems.push(`débit « ${debitRaw} » illisible`);
  if (credit.status === "invalid") problems.push(`crédit « ${creditRaw} » illisible`);
  if (problems.length > 0) return { error: problems.join(" ; ") };
  if (debit.status === "empty" && credit.status === "empty") return { error: "montant absent (ni débit ni crédit)" };
  const debitCents = debit.status === "ok" ? Math.abs(debit.cents) : 0;
  const creditCents = credit.status === "ok" ? Math.abs(credit.cents) : 0;
  if (debitCents !== 0 && creditCents !== 0) return { error: "débit et crédit renseignés tous les deux, montant ambigu" };
  // Débit = sortie (négatif), crédit = entrée (positif)
  return { cents: debitCents !== 0 ? -debitCents : creditCents };
}

export function mapStatementRows(
  rows: Array<Record<string, string>>,
  mapping: StatementColumnMapping,
  lineNumbers?: number[],
): MappedStatementRows {
  const result: MappedStatementRows = { rows: [], errors: [], ignoredBlank: 0, ignoredZero: 0 };

  for (const [index, row] of rows.entries()) {
    const line = lineNumbers?.[index] ?? index + 2; // en-tête = ligne 1
    const date = cell(row, mapping.date);
    const label = cell(row, mapping.label);
    const amountCells = mapping.amountMode === "single"
      ? [cell(row, mapping.amount)]
      : [cell(row, mapping.debit), cell(row, mapping.credit)];

    if (!date && !label && amountCells.every((c) => !c)) {
      result.ignoredBlank += 1;
      continue;
    }

    const problems: string[] = [];
    if (!date) problems.push("date absente");
    else if (!parseStatementDate(date)) {
      problems.push(`date « ${date} » invalide (jour inexistant ou format non reconnu, attendu JJ/MM/AAAA ou AAAA-MM-JJ)`);
    }
    if (!label) problems.push("libellé absent");
    const amount = mapping.amountMode === "single"
      ? readSingle(amountCells[0])
      : readSplit(amountCells[0], amountCells[1]);
    if ("error" in amount) problems.push(amount.error);

    if (problems.length > 0) {
      result.errors.push({ line, reason: `Ligne ${line} : ${problems.join(" ; ")}.` });
      continue;
    }
    if (!("cents" in amount)) continue;
    if (amount.cents === 0) {
      result.ignoredZero += 1;
      continue;
    }

    const reference = cell(row, mapping.reference);
    result.rows.push({
      transactionDate: date,
      amount: amount.cents / 100,
      label,
      reference: reference || undefined,
      line,
    });
  }

  return result;
}

/**
 * Contrôle des lignes déjà structurées (relevé PDF lu par l'IA) : dates au calendrier,
 * libellé présent, montant numérique — les contrôles du serveur (`classifyStatementRows`),
 * faits avant l'envoi pour être visibles à l'aperçu.
 */
export function checkStatementRows(rows: StatementImportRow[]): StatementRowError[] {
  const errors: StatementRowError[] = [];
  for (const [index, row] of rows.entries()) {
    const line = row.line ?? index + 1;
    const problems: string[] = [];
    const date = String(row.transactionDate ?? "").trim();
    if (!date) problems.push("date absente");
    else if (!parseStatementDate(date)) {
      problems.push(`date « ${date} » invalide (jour inexistant ou format non reconnu, attendu JJ/MM/AAAA ou AAAA-MM-JJ)`);
    }
    if (!String(row.label ?? "").trim()) problems.push("libellé absent");
    if (typeof row.amount !== "number" || !Number.isFinite(row.amount)) problems.push("montant illisible");
    if (problems.length > 0) errors.push({ line, reason: `Ligne ${line} : ${problems.join(" ; ")}.` });
  }
  return errors;
}
