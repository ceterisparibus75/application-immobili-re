/**
 * Import d'un relevé locataire exporté d'un ancien logiciel — logique PURE,
 * isomorphe (client ET serveur). Audit Codex du 16/12/2026, A200 à A204.
 *
 * - Montants en centimes entiers (`parseImportAmount`) : une cellule non vide
 *   illisible met la ligne en erreur, jamais à zéro (A203).
 * - Dates contrôlées au calendrier réel (`isValidCalendarDate`) : le 31/02 est
 *   refusé, plus de report au 03/03 (A204).
 * - Signe : montant = débit − crédit, SANS valeur absolue. Un débit négatif est
 *   une contre-passation qui diminue la dette, un crédit négatif l'augmente.
 *   Débit ET crédit renseignés sur la même ligne : ligne ambiguë, importée
 *   seulement après confirmation (A202).
 * - Le « solde après mouvement » du fichier est une donnée de CONTRÔLE : il
 *   n'est jamais substitué au cumul calculé (A201). Le solde d'ouverture qu'il
 *   révèle devient une ligne explicite « Solde repris au JJ/MM/AAAA ».
 * - Empreinte et doublons (A200) : `ledgerFingerprintPayload` (contenu
 *   normalisé, haché en SHA-256 côté serveur) et `findLedgerDuplicates`.
 */

import { isValidCalendarDate } from "@/lib/bank-statement-import";
import { parseImportAmount } from "@/lib/import-amount";

// ─── Dates ────────────────────────────────────────────────────────────────────

export type ParsedLedgerDate =
  | { status: "empty" }
  | { status: "ok"; value: string }
  | { status: "invalid" };

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Vrai si `value` est un jour « AAAA-MM-JJ » qui existe au calendrier. */
export function isValidIsoDay(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return Boolean(m && isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3])));
}

/**
 * Lit une date de relevé : `AAAA-MM-JJ` (heure éventuelle ignorée),
 * `JJ/MM/AAAA`, `JJ-MM-AAAA`, `JJ.MM.AAAA` (jour et mois sur 1 ou 2 chiffres,
 * année sur 2 chiffres = 20AA). Rend `invalid` pour toute autre forme et pour
 * un jour inexistant (31/02, 29/02/2025, mois 13).
 */
export function parseLedgerDate(raw: unknown): ParsedLedgerDate {
  if (raw === null || raw === undefined) return { status: "empty" };
  const s = String(raw).trim();
  if (!s) return { status: "empty" };
  let y: number, mo: number, d: number;
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  const fr = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2}|\d{4})$/);
  if (iso) {
    [y, mo, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  } else if (fr) {
    d = Number(fr[1]);
    mo = Number(fr[2]);
    y = fr[3].length === 2 ? 2000 + Number(fr[3]) : Number(fr[3]);
  } else {
    return { status: "invalid" };
  }
  if (!isValidCalendarDate(y, mo, d)) return { status: "invalid" };
  return { status: "ok", value: `${y}-${pad2(mo)}-${pad2(d)}` };
}

/** « AAAA-MM-JJ » → « JJ/MM/AAAA ». */
export function formatIsoDayFr(value: string): string {
  const [y, m, d] = value.split("-");
  return `${d}/${m}/${y}`;
}

/** Veille d'un jour « AAAA-MM-JJ ». */
export function previousIsoDay(value: string): string {
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d - 1));
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Libellé de la ligne de solde d'ouverture créée à l'import. */
export function openingBalanceLabel(day: string): string {
  return `Solde repris au ${formatIsoDayFr(day)}`;
}

// ─── Lignes ───────────────────────────────────────────────────────────────────

/** Ligne prête à envoyer au serveur (montants en euros signés, chaînes de période). */
export interface LedgerImportLine {
  date: string;
  label: string;
  debit: number;
  credit: number;
  balanceAfter?: number;
  reference?: string;
  periodLabel?: string;
  periodStart?: string;
  periodEnd?: string;
  /** Débit ET crédit renseignés : confirmé par l'utilisateur. */
  confirmAmbiguous?: boolean;
}

export interface ParsedLedgerLine extends LedgerImportLine {
  /** Numéro de la ligne dans le fichier (en-tête = 1). */
  rowNumber: number;
  /** Montant net en centimes : positif = dû par le locataire. */
  netCents: number;
  /** Débit ou crédit négatif : contre-passation (signalée, importée). */
  counterEntry: boolean;
  /** Débit et crédit renseignés tous les deux : confirmation requise. */
  ambiguous: boolean;
}

export interface LedgerRowError {
  rowNumber: number;
  message: string;
}

/** Normalise un en-tête de colonne (« Débit » → « debit »). */
export function normalizeHeader(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findCell(row: Record<string, unknown>, aliases: string[]): string {
  const normalizedAliases = aliases.map(normalizeHeader);
  for (const [key, value] of Object.entries(row)) {
    if (normalizedAliases.includes(normalizeHeader(key))) return String(value ?? "").trim();
  }
  return "";
}

function parsePeriod(value: string): { periodLabel?: string; periodStart?: string; periodEnd?: string } {
  const periodLabel = value.trim() || undefined;
  if (!periodLabel) return {};
  const monthYear = periodLabel.match(/^(\d{1,2})[/-](\d{4})$/);
  if (monthYear) {
    const year = Number(monthYear[2]);
    const month = Number(monthYear[1]);
    if (month >= 1 && month <= 12) {
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      return { periodLabel, periodStart: `${year}-${pad2(month)}-01`, periodEnd: `${year}-${pad2(month)}-${pad2(lastDay)}` };
    }
  }
  return { periodLabel };
}

const COLUMNS = {
  date: ["date", "date mouvement", "date opération", "date operation", "echeance", "échéance"],
  label: ["libellé", "libelle", "label", "description", "opération", "operation", "intitulé", "intitule"],
  debit: ["débit", "debit", "doit", "montant débit", "montant debit"],
  credit: ["crédit", "credit", "avoir", "paiement", "montant crédit", "montant credit"],
  balance: ["solde", "solde après", "solde apres", "balance", "balance after"],
  reference: ["référence", "reference", "ref", "pièce", "piece"],
  period: ["période", "periode", "period", "mois", "terme"],
  periodStart: ["début période", "debut periode", "period start", "date début", "date debut"],
  periodEnd: ["fin période", "fin periode", "period end", "date fin"],
};

/**
 * Analyse une ligne du fichier. Rend la ligne normalisée ou la liste de ses
 * erreurs (une ligne en erreur n'est jamais importée).
 */
export function parseLedgerRow(
  row: Record<string, unknown>,
  rowNumber: number,
): { line: ParsedLedgerLine } | { errors: string[] } {
  const errors: string[] = [];
  const rawDate = findCell(row, COLUMNS.date);
  const date = parseLedgerDate(rawDate);
  if (date.status === "empty") errors.push("date absente");
  else if (date.status === "invalid") errors.push(`date « ${rawDate} » invalide (jour inexistant ou format non reconnu)`);

  const label = findCell(row, COLUMNS.label);
  if (!label) errors.push("libellé absent");

  const amountCell = (aliases: string[], name: string) => {
    const raw = findCell(row, aliases);
    const parsed = parseImportAmount(raw);
    if (parsed.status === "invalid") {
      errors.push(`${name} « ${raw} » illisible`);
      return null;
    }
    return parsed.status === "ok" ? parsed.cents : 0;
  };
  const debitCents = amountCell(COLUMNS.debit, "débit");
  const creditCents = amountCell(COLUMNS.credit, "crédit");
  const balanceRaw = findCell(row, COLUMNS.balance);
  const balanceParsed = parseImportAmount(balanceRaw);
  if (balanceParsed.status === "invalid") errors.push(`solde « ${balanceRaw} » illisible`);

  const periodStartRaw = findCell(row, COLUMNS.periodStart);
  const periodEndRaw = findCell(row, COLUMNS.periodEnd);
  const periodStart = parseLedgerDate(periodStartRaw);
  const periodEnd = parseLedgerDate(periodEndRaw);
  if (periodStart.status === "invalid") errors.push(`début de période « ${periodStartRaw} » invalide`);
  if (periodEnd.status === "invalid") errors.push(`fin de période « ${periodEndRaw} » invalide`);

  if (debitCents !== null && creditCents !== null && debitCents === 0 && creditCents === 0) {
    errors.push("débit ou crédit requis");
  }
  if (errors.length > 0 || date.status !== "ok" || debitCents === null || creditCents === null) {
    return { errors };
  }

  const period = parsePeriod(findCell(row, COLUMNS.period));
  const reference = findCell(row, COLUMNS.reference);
  return {
    line: {
      rowNumber,
      date: date.value,
      label,
      debit: debitCents / 100,
      credit: creditCents / 100,
      balanceAfter: balanceParsed.status === "ok" ? balanceParsed.cents / 100 : undefined,
      reference: reference || undefined,
      periodLabel: period.periodLabel,
      periodStart: periodStart.status === "ok" ? periodStart.value : period.periodStart,
      periodEnd: periodEnd.status === "ok" ? periodEnd.value : period.periodEnd,
      netCents: debitCents - creditCents,
      counterEntry: debitCents < 0 || creditCents < 0,
      ambiguous: debitCents !== 0 && creditCents !== 0,
    },
  };
}

/** Analyse toutes les lignes d'un fichier (en-tête = ligne 1). */
export function parseLedgerRows(rows: Array<Record<string, unknown>>): {
  lines: ParsedLedgerLine[];
  errors: LedgerRowError[];
} {
  const lines: ParsedLedgerLine[] = [];
  const errors: LedgerRowError[] = [];
  rows.forEach((row, index) => {
    const rowNumber = index + 2;
    const result = parseLedgerRow(row, rowNumber);
    if ("line" in result) lines.push(result.line);
    else errors.push({ rowNumber, message: `Ligne ${rowNumber} : ${result.errors.join(", ")}` });
  });
  return { lines, errors };
}

// ─── Solde d'ouverture et contrôle des soldes du fichier ─────────────────────

type CentsLine = { date: string; debit: number; credit: number; balanceAfter?: number | null; position?: number };

function netCentsOf(line: CentsLine): number {
  return Math.round(line.debit * 100) - Math.round(line.credit * 100);
}

/**
 * Solde d'ouverture révélé par le fichier : solde après le premier mouvement
 * moins ce mouvement. `null` si la première ligne n'a pas de solde ou si
 * l'ouverture est nulle.
 */
export function detectOpeningBalanceCents(lines: ReadonlyArray<CentsLine>): number | null {
  const firstLine = lines[0];
  if (!firstLine || typeof firstLine.balanceAfter !== "number") return null;
  const opening = Math.round(firstLine.balanceAfter * 100) - netCentsOf(firstLine);
  return opening === 0 ? null : opening;
}

export interface LedgerBalanceGap {
  /** Position de la ligne dans le relevé (1 = première ligne de données). */
  line: number;
  date: string;
  fileBalanceCents: number;
  computedBalanceCents: number;
}

/**
 * Compare le « solde après » de chaque ligne au cumul calculé (ouverture +
 * mouvements du fichier). Les écarts sont SIGNALÉS ; le cumul calculé fait foi.
 */
export function checkLedgerBalanceGaps(
  lines: ReadonlyArray<CentsLine>,
  openingCents: number,
): LedgerBalanceGap[] {
  const gaps: LedgerBalanceGap[] = [];
  let running = openingCents;
  lines.forEach((line, index) => {
    running += netCentsOf(line);
    if (typeof line.balanceAfter !== "number") return;
    const fileCents = Math.round(line.balanceAfter * 100);
    if (fileCents !== running) {
      gaps.push({ line: line.position ?? index + 1, date: line.date, fileBalanceCents: fileCents, computedBalanceCents: running });
    }
  });
  return gaps;
}

// ─── Empreinte et doublons ───────────────────────────────────────────────────

/** Libellé normalisé pour la comparaison : casse, accents, ponctuation et espaces neutralisés. */
export function normalizeLedgerLabel(label: string): string {
  return label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Clé d'un mouvement : jour, montant net en centimes, libellé normalisé. */
export function ledgerMovementKey(day: string, netCents: number, label: string): string {
  return `${day}|${netCents}|${normalizeLedgerLabel(label)}`;
}

/**
 * Contenu normalisé du relevé, à hacher (SHA-256) pour reconnaître un fichier
 * déjà importé : l'ordre des lignes, les cellules et les montants en centimes,
 * indépendamment des espaces, de la casse et du format des nombres.
 */
export function ledgerFingerprintPayload(lines: ReadonlyArray<LedgerImportLine>): string {
  return JSON.stringify(lines.map((line) => [
    line.date,
    normalizeLedgerLabel(line.label),
    Math.round(line.debit * 100),
    Math.round(line.credit * 100),
    typeof line.balanceAfter === "number" ? Math.round(line.balanceAfter * 100) : null,
    (line.reference ?? "").trim().toLowerCase(),
    (line.periodLabel ?? "").trim().toLowerCase(),
  ]));
}

export interface ExistingLedgerMovement {
  day: string;
  amountCents: number;
  label: string;
}

export interface LedgerDuplicate {
  /** Position de la ligne dans le relevé (1 = première ligne de données). */
  line: number;
  date: string;
  label: string;
  amountCents: number;
  /** COMPTE : déjà présent dans le compte du locataire ; FICHIER : répété dans le fichier. */
  source: "COMPTE" | "FICHIER";
}

/** Mouvements en double : même jour, même montant au centime, même libellé normalisé. */
export function findLedgerDuplicates(
  lines: ReadonlyArray<LedgerImportLine>,
  existing: ReadonlyArray<ExistingLedgerMovement>,
): LedgerDuplicate[] {
  const existingKeys = new Set(existing.map((m) => ledgerMovementKey(m.day, m.amountCents, m.label)));
  const seen = new Set<string>();
  const duplicates: LedgerDuplicate[] = [];
  lines.forEach((line, index) => {
    const net = netCentsOf(line);
    const key = ledgerMovementKey(line.date, net, line.label);
    const base = { line: index + 1, date: line.date, label: line.label, amountCents: net };
    if (existingKeys.has(key)) duplicates.push({ ...base, source: "COMPTE" });
    else if (seen.has(key)) duplicates.push({ ...base, source: "FICHIER" });
    seen.add(key);
  });
  return duplicates;
}
