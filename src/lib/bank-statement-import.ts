import { normalizeLabel } from "@/lib/normalize-label";
import { IMPORT_DATE_FORMATS, isValidCalendarDate, parseImportDate } from "@/lib/date-parse";
import { parseImportAmount, type ParsedImportAmount } from "@/lib/import-amount";

/**
 * Logique pure de l'import des relevés bancaires (CSV, XLSX, PDF lu par l'IA) :
 * contrôle strict des dates et classement de chaque ligne (nouvelle, doublon,
 * doublon possible, invalide). Aucune lecture ni écriture en base ici.
 */

// ─── Dates ────────────────────────────────────────────────────────────────────

// Règle commune des dates importées (A236) : `src/lib/date-parse.ts`.
export { isValidCalendarDate };

/**
 * Lit une date de relevé : `AAAA-MM-JJ` (ISO, heure éventuelle ignorée) ou
 * `JJ/MM/AAAA`, `JJ-MM-AAAA`, `JJ.MM.AAAA` — règle unique `parseImportDate`.
 * Retourne `null` pour une date absente, illisible, ambiguë ou inexistante
 * (31/02, 29/02 d'une année non bissextile, mois 13…) : jamais de report
 * silencieux au mois suivant. La date rendue est le jour à minuit UTC.
 */
export function parseStatementDate(input: string | null | undefined): Date | null {
  if (typeof input !== "string") return null;
  const parsed = parseImportDate(input);
  if (parsed.status !== "ok") return null;
  const [y, m, d] = parsed.value.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

// ─── Montants ─────────────────────────────────────────────────────────────────

/**
 * Lit un montant de relevé (A235) — règle commune `parseImportAmount`
 * (`src/lib/import-amount.ts`, centimes entiers) : signe moins final
 * « 125,00- », parenthèses comptables « (125,00) », signe moins typographique
 * (U+2212) ou tiret demi-cadratin (U+2013), espaces insécables, symbole €.
 * Une valeur illisible (« 12x34 ») rend `invalid`, jamais zéro ni une lecture
 * partielle.
 */
export function parseStatementAmount(raw: unknown): ParsedImportAmount {
  return parseImportAmount(typeof raw === "string" ? raw.replace(/[\u2013\u2012\u2014]/g, "-") : raw);
}

/** Clé de jour `AAAA-MM-JJ` (heure locale, comme l'empreinte historique ; le serveur tourne en UTC). */
export function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Numéro de jour calendaire (pour comparer deux dates à ±1 jour sans heure d'été). */
function dayNumber(d: Date): number {
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

// ─── Classement des lignes ────────────────────────────────────────────────────

export type StatementImportRow = {
  /** Jour « AAAA-MM-JJ » (ou texte d'origine si la date est illisible, pour le message). */
  transactionDate: string;
  /** Montant en euros ; `null` si la cellule est vide ou illisible (la ligne est alors rejetée). */
  amount: number | null;
  label: string;
  reference?: string;
  /** Numéro de la ligne dans le fichier d'origine (en-tête compris), pour les messages. */
  line?: number;
  /** Motif de lecture du montant (« montant « 12x34 » illisible »), repris dans le rejet. */
  amountError?: string;
};

export type ExistingStatementTransaction = {
  transactionDate: Date;
  amount: number;
  label: string;
  reference?: string | null;
  externalId?: string | null;
  importBatch?: string | null;
};

export type StatementRowDecision =
  | { kind: "invalid"; index: number; line: number; reason: string }
  /** Ligne vide ou ligne de total/solde sans date : ignorée explicitement, avec son motif (A237). */
  | { kind: "ignored"; index: number; line: number; reason: string }
  | { kind: "duplicate"; index: number; line: number }
  | {
      kind: "new";
      index: number;
      line: number;
      date: Date;
      label: string;
      reference: string | null;
      amount: number;
      /** Opération proche (même montant et libellé à un jour près) : à contrôler avant toute insertion. */
      possibleDuplicate: boolean;
    };

/**
 * Lots issus d'une synchronisation bancaire (Powens `sync-…`, Qonto
 * `qonto-sync-…`) : leur `reference` est l'identifiant interne du connecteur,
 * pas la référence imprimée sur le relevé — on ne la compare pas à celle du
 * fichier.
 */
function isConnectorBatch(importBatch: string | null | undefined): boolean {
  return !!importBatch && (importBatch.startsWith("sync-") || importBatch.startsWith("qonto-sync-"));
}

/** Deux références renseignées et différentes : jamais la même opération. */
function referencesConflict(a: string | null, b: string | null): boolean {
  return !!a && !!b && a !== b;
}

type KnownOperation = { day: number; reference: string | null };

/**
 * Ligne de total ou de solde d'un export bancaire (« Total des opérations »,
 * « Solde au 31/01/2026 », « Sous-total », « Report »…) : ignorée seulement
 * quand elle n'a pas de date — une opération datée est toujours examinée.
 */
const TOTAL_LINE_RE = /^(?:total|totaux|sous[- ]?total|solde|ancien solde|nouveau solde|report|à reporter|a reporter)\b/i;

/**
 * Classe les lignes d'un relevé.
 *
 * - **Ignorée** (A237) : ligne vide, ou ligne de total / de solde sans date —
 *   comptée et listée avec son motif.
 * - **Invalide** : date absente, illisible, ambiguë ou inexistante, libellé
 *   vide, montant absent, illisible ou nul — rejetée avec le numéro de ligne et
 *   la raison.
 * - Doublon écarté uniquement par référence bancaire stable du compte.
 * - Une ressemblance à zéro ou un jour près est signalée sans fusion.
 * - Deux opérations aux références différentes (ex. A1 le 01/02 et B2 le
 *   02/02, « VIR LOYER », 750 €) ne sont jamais des doublons.
 *
 * @param knownExternalIds identifiants (`externalId`) déjà présents sur le
 *   compte, toutes dates confondues — l'index unique `[bankAccountId, externalId]`
 *   refuserait sinon l'insertion.
 */
export function classifyStatementRows(
  rows: StatementImportRow[],
  existing: ExistingStatementTransaction[],
  knownExternalIds: Iterable<string> = []
): StatementRowDecision[] {
  const externalIds = new Set<string>(knownExternalIds);
  const byAmountAndLabel = new Map<string, KnownOperation[]>();

  const remember = (key: string, op: KnownOperation) => {
    const list = byAmountAndLabel.get(key);
    if (list) list.push(op);
    else byAmountAndLabel.set(key, [op]);
  };

  for (const tx of existing) {
    if (tx.externalId) externalIds.add(tx.externalId);
    const date = new Date(tx.transactionDate);
    if (isNaN(date.getTime())) continue;
    const key = `${Math.round(tx.amount * 100)}|${normalizeLabel(tx.label)}`;
    const reference = isConnectorBatch(tx.importBatch)
      ? null
      : (tx.reference?.trim() || tx.externalId?.trim() || null);
    remember(key, { day: dayNumber(date), reference });
  }

  return rows.map((row, index): StatementRowDecision => {
    const line = typeof row.line === "number" && row.line > 0 ? row.line : index + 1;
    const rawDate = typeof row.transactionDate === "string" ? row.transactionDate.trim() : "";
    const label = typeof row.label === "string" ? row.label.trim() : "";
    const amountGiven = (row.amount !== null && row.amount !== undefined) || !!row.amountError;

    // Chaque ligne a un sort explicite (A237) : rien n'est retiré avant ce classement.
    if (!rawDate && !label && !amountGiven) {
      return { kind: "ignored", index, line, reason: `Ligne ${line} : ligne vide.` };
    }
    if (!rawDate && TOTAL_LINE_RE.test(label)) {
      return { kind: "ignored", index, line, reason: `Ligne ${line} : ligne de total ou de solde « ${label} » sans date.` };
    }
    if (!rawDate) return { kind: "invalid", index, line, reason: `Ligne ${line} : date absente.` };
    const parsedDate = parseImportDate(rawDate);
    if (parsedDate.status !== "ok") {
      const detail =
        parsedDate.status === "invalid" ? parsedDate.reason : `date « ${rawDate} » invalide (attendu ${IMPORT_DATE_FORMATS})`;
      return { kind: "invalid", index, line, reason: `Ligne ${line} : ${detail}.` };
    }
    const [year, month, day0] = parsedDate.value.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day0));
    if (!label) return { kind: "invalid", index, line, reason: `Ligne ${line} : libellé absent.` };
    if (row.amount === null || row.amount === undefined) {
      return {
        kind: "invalid",
        index,
        line,
        reason: `Ligne ${line} : ${row.amountError ?? "montant absent"}.`,
      };
    }
    if (typeof row.amount !== "number" || !Number.isFinite(row.amount)) {
      return { kind: "invalid", index, line, reason: `Ligne ${line} : montant illisible.` };
    }
    // Montant arrondi au centime (lecture en centimes entiers) ; un montant nul n'est pas une opération.
    const amount = Math.round(row.amount * 100) / 100;
    if (amount === 0) {
      return { kind: "invalid", index, line, reason: `Ligne ${line} : montant nul (0,00 €), opération non importée.` };
    }

    const reference = row.reference?.trim() || null;

    // 1. Référence bancaire déjà connue du compte (ou plus haut dans le fichier).
    if (reference && externalIds.has(reference)) return { kind: "duplicate", index, line };

    const key = `${Math.round(amount * 100)}|${normalizeLabel(label)}`;
    const day = dayNumber(date);
    const candidates = byAmountAndLabel.get(key) ?? [];
    const comparable = candidates.filter((c) => !referencesConflict(reference, c.reference));

    const possibleDuplicate = comparable.some((c) => Math.abs(c.day - day) <= 1);

    remember(key, { day, reference });
    if (reference) externalIds.add(reference);

    return { kind: "new", index, line, date, label, reference, amount, possibleDuplicate };
  });
}

// ─── Lignes d'un fichier CSV / XLSX ───────────────────────────────────────────

/** Valeur d'une cellule telle que la rend `parseImportFile` (`cellValues`). */
export type StatementCellValue = string | number | Date | null | undefined;

export type StatementColumnMapping = {
  date: string;
  amount: string;
  label: string;
  reference: string;
  debit: string;
  credit: string;
  amountMode: "single" | "split";
};

export type StatementSourceFile = {
  rows: Record<string, string>[];
  /** Valeurs typées (dates Excel, nombres) alignées sur `rows`, si le lecteur les fournit. */
  cellValues?: Record<string, StatementCellValue>[];
  /** Numéro de ligne d'origine de chaque enregistrement (en-tête = 1). */
  lineNumbers?: number[];
  /** Lignes entièrement vides entre l'en-tête et la dernière ligne remplie. */
  emptyLines?: number[];
};

function centsToEuros(cents: number): number {
  return cents / 100;
}

/**
 * `what` : nom de la valeur dans le message (« montant », « débit », « crédit ») —
 * « Ligne 3 : montant « 12a » illisible. », « Ligne 2 : débit « 45,1O » illisible. ».
 */
function amountFromCell(raw: StatementCellValue, what: string): { cents: number | null; error?: string; empty: boolean } {
  if (raw instanceof Date) return { cents: null, error: `${what} illisible (cellule au format date)`, empty: false };
  const parsed = parseStatementAmount(raw);
  if (parsed.status === "empty") return { cents: null, empty: true };
  if (parsed.status === "invalid") {
    return { cents: null, error: `${what} « ${String(raw).trim()} » illisible`, empty: false };
  }
  return { cents: parsed.cents, empty: false };
}

/**
 * Transforme les enregistrements d'un fichier CSV / XLSX en lignes de relevé,
 * SANS en retirer aucune (A237) : chaque enregistrement et chaque ligne vide
 * intermédiaire donnent une ligne, que `classifyStatementRows` classe
 * ensuite (importée, rejetée, ignorée, doublon). Les dates sont ramenées à
 * « AAAA-MM-JJ » par `parseImportDate` (dates Excel comprises, A236) ; les
 * montants sont lus par `parseStatementAmount` (A235) — un montant illisible
 * donne `amount: null` et son motif, jamais zéro. Numéros de ligne d'origine
 * conservés (A241).
 *
 * Débit / crédit séparés : débit = sortie (négatif), crédit = entrée
 * (positif) ; les deux renseignés et non nuls = ligne rejetée (sens ambigu).
 */
export function buildStatementRows(file: StatementSourceFile, mapping: StatementColumnMapping): StatementImportRow[] {
  const out: Array<StatementImportRow & { line: number }> = [];

  file.rows.forEach((record, index) => {
    const typed = file.cellValues?.[index];
    const value = (column: string): StatementCellValue => {
      if (!column) return undefined;
      const v = typed?.[column];
      return v === undefined ? record[column] : v;
    };
    const text = (column: string) => (column ? (record[column] ?? "").trim() : "");
    const line = file.lineNumbers?.[index] ?? index + 2;

    const date = parseImportDate(value(mapping.date));
    const transactionDate = date.status === "ok" ? date.value : text(mapping.date);

    let amount: number | null = null;
    let amountError: string | undefined;
    if (mapping.amountMode === "single") {
      const a = amountFromCell(value(mapping.amount), "montant");
      amount = a.cents === null ? null : centsToEuros(a.cents);
      amountError = a.error;
    } else {
      const d = amountFromCell(value(mapping.debit), "débit");
      const c = amountFromCell(value(mapping.credit), "crédit");
      if (d.error || c.error) {
        amountError = [d.error, c.error].filter(Boolean).join(" ; ");
      } else if (d.cents && c.cents) {
        amountError = "débit et crédit renseignés tous les deux, montant ambigu";
      } else if (d.cents) {
        amount = centsToEuros(-Math.abs(d.cents));
      } else if (c.cents) {
        amount = centsToEuros(Math.abs(c.cents));
      } else if (!d.empty || !c.empty) {
        amount = 0; // « 0,00 » renseigné : rejeté comme montant nul.
      } else if (text(mapping.date) || text(mapping.label)) {
        amountError = "montant absent (ni débit ni crédit)"; // ligne entièrement vide : ignorée
      }
    }

    out.push({
      transactionDate,
      amount,
      label: text(mapping.label),
      reference: text(mapping.reference) || undefined,
      line,
      ...(amountError ? { amountError } : {}),
    });
  });

  for (const line of file.emptyLines ?? []) {
    out.push({ transactionDate: "", amount: null, label: "", line });
  }
  return out.sort((a, b) => a.line - b.line);
}

/** Contrôle avant toute écriture. Une référence n'identifie une reprise que
 * si le jour, le montant signé et le libellé complet sont aussi identiques.
 * Ne pas effacer les chiffres du libellé pour cette comparaison. */
export function statementConflict(rows: StatementImportRow[], existing: ExistingStatementTransaction[]) {
  const identities = new Map<string, Set<string>>();
  const fingerprint = (date: Date, amount: number, label: string) =>
    JSON.stringify([toDateKey(date), Math.round(amount * 100), label.trim().replace(/\s+/g," ").toLowerCase()]);
  function remember(key: string, value: string) {
    const values = identities.get(key) ?? new Set<string>();
    values.add(value);
    identities.set(key, values);
  }
  for (const tx of existing) {
    const refs = [tx.externalId, isConnectorBatch(tx.importBatch) ? null : tx.reference];
    for (const ref of refs) if (ref?.trim()) {
      remember(ref.trim(), fingerprint(tx.transactionDate,tx.amount,tx.label));
    }
  }
  for (const [index,row] of rows.entries()) {
    const ref = row.reference?.trim();
    if (!ref) continue;
    const parsed = classifyStatementRows([row],[])[0];
    if (parsed.kind !== "new") continue;
    const value = fingerprint(parsed.date,parsed.amount,parsed.label);
    const known = identities.get(ref);
    if (known && (known.size !== 1 || !known.has(value))) {
      return `Ligne ${row.line ?? index + 1} : référence déjà utilisée avec un montant, une date ou un libellé différent. Import suspendu, aucune opération ajoutée. Vérifiez le relevé.`;
    }
    remember(ref,value);
  }
  return null;
}
