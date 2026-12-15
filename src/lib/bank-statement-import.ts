import { normalizeLabel } from "@/lib/normalize-label";

/**
 * Logique pure de l'import des relevés bancaires (CSV, XLSX, PDF lu par l'IA) :
 * contrôle strict des dates et classement de chaque ligne (nouvelle, doublon,
 * doublon possible, invalide). Aucune lecture ni écriture en base ici.
 */

// ─── Dates ────────────────────────────────────────────────────────────────────

const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

/** Vrai si (année, mois 1-12, jour) désigne un jour qui existe au calendrier. */
export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || day > 31) return false;
  // Recomposition : le 31/02 deviendrait le 03/03 — jour, mois et année doivent revenir identiques.
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * Lit une date de relevé : `AAAA-MM-JJ` (ISO, heure éventuelle) ou `JJ/MM/AAAA`,
 * `JJ-MM-AAAA`, `JJ.MM.AAAA`. Retourne `null` pour une date absente, illisible
 * ou inexistante (31/02, 29/02 d'une année non bissextile, mois 13…) : jamais
 * de report silencieux au mois suivant.
 */
export function parseStatementDate(input: string | null | undefined): Date | null {
  if (typeof input !== "string" || !input.trim()) return null;
  const s = input.trim();

  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    if (!isValidCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]))) return null;
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  const fr = s.match(/^(\d{2})[/\-.](\d{2})[/\-.](\d{4})/);
  if (fr) {
    const day = Number(fr[1]);
    const month = Number(fr[2]);
    const year = Number(fr[3]);
    if (!isValidCalendarDate(year, month, day)) return null;
    return new Date(year, month - 1, day);
  }

  return null;
}

/** Clé de jour `AAAA-MM-JJ` (heure locale, comme l'empreinte historique). */
export function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Numéro de jour calendaire (pour comparer deux dates à ±1 jour sans heure d'été). */
function dayNumber(d: Date): number {
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

// ─── Classement des lignes ────────────────────────────────────────────────────

export type StatementImportRow = {
  transactionDate: string;
  amount: number;
  label: string;
  reference?: string;
  /** Numéro de la ligne dans le fichier d'origine (en-tête compris), pour les messages. */
  line?: number;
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
  | { kind: "duplicate"; index: number; line: number }
  | {
      kind: "new";
      index: number;
      line: number;
      date: Date;
      label: string;
      reference: string | null;
      amount: number;
      /** Opération proche (même montant et libellé à un jour près) : importée mais signalée. */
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
 * Classe les lignes d'un relevé.
 *
 * - **Invalide** : date absente ou inexistante, libellé vide, montant illisible —
 *   rejetée avec le numéro de ligne et la raison.
 * - **Doublon** (écarté) : référence déjà connue du compte (`externalId`), ou
 *   même jour + même montant + même libellé normalisé, sauf si les deux
 *   opérations portent des références différentes.
 * - **Doublon possible** (importé et signalé) : même montant et même libellé à
 *   un jour près, sans références différentes. La tolérance de date ne rejette
 *   jamais une ligne.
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

    if (!rawDate) return { kind: "invalid", index, line, reason: `Ligne ${line} : date absente.` };
    const date = parseStatementDate(rawDate);
    if (!date) {
      return {
        kind: "invalid",
        index,
        line,
        reason: `Ligne ${line} : date « ${rawDate} » invalide (jour inexistant ou format non reconnu, attendu JJ/MM/AAAA ou AAAA-MM-JJ).`,
      };
    }
    const label = typeof row.label === "string" ? row.label.trim() : "";
    if (!label) return { kind: "invalid", index, line, reason: `Ligne ${line} : libellé absent.` };
    if (typeof row.amount !== "number" || !Number.isFinite(row.amount)) {
      return { kind: "invalid", index, line, reason: `Ligne ${line} : montant illisible.` };
    }

    const reference = row.reference?.trim() || null;

    // 1. Référence bancaire déjà connue du compte (ou plus haut dans le fichier).
    if (reference && externalIds.has(reference)) return { kind: "duplicate", index, line };

    const key = `${Math.round(row.amount * 100)}|${normalizeLabel(label)}`;
    const day = dayNumber(date);
    const candidates = byAmountAndLabel.get(key) ?? [];
    const comparable = candidates.filter((c) => !referencesConflict(reference, c.reference));

    // 2. Même jour, même montant, même libellé, références compatibles : vrai doublon.
    if (comparable.some((c) => c.day === day)) return { kind: "duplicate", index, line };

    // 3. Même montant et libellé à un jour près : importée, signalée « doublon possible ».
    const possibleDuplicate = comparable.some((c) => Math.abs(c.day - day) === 1);

    remember(key, { day, reference });
    if (reference) externalIds.add(reference);

    return { kind: "new", index, line, date, label, reference, amount: row.amount, possibleDuplicate };
  });
}
