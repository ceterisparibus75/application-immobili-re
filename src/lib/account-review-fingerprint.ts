// Empreinte des mouvements d'un compte révisé (audit Codex du 16/12/2026, A161).
// Pas de "use server" : module partagé par les actions de révision et de clôture.

import { createHash } from "node:crypto";

import { fiscalYearDateRange, toAccountingDateKey } from "@/lib/accounting-dates";
import { prisma } from "@/lib/prisma";

export const ACCOUNT_REVIEW_FINGERPRINT_VERSION = 1;

/**
 * Empreinte mémorisée à la validation d'un compte (`AccountReview.reviewedFingerprint`).
 * - montants en centimes entiers (jamais de comparaison de flottants) ;
 * - `lastMovementAt` : dernière modification des écritures du compte, conservée pour
 *   l'information mais NON comparée (la validation d'un brouillon, la clôture et la
 *   numérotation FEC la changent sans modifier les mouvements) ;
 * - `hash` : SHA-256 des lignes (identifiant, débit, crédit, date comptable), qui détecte
 *   une ligne remplacée, déplacée ou redatée même à totaux égaux.
 */
export type AccountMovementFingerprint = {
  version: number;
  debitCents: number;
  creditCents: number;
  balanceCents: number;
  lineCount: number;
  lastMovementAt: string | null;
  hash: string;
};

/** État d'une révision validée par rapport aux mouvements actuels. */
export type ReviewFreshness = "CURRENT" | "MOVEMENTS_CHANGED" | "NO_FINGERPRINT";

export type FingerprintLine = {
  id: string;
  accountId: string;
  debit: number;
  credit: number;
  journalEntry: { entryDate: Date; updatedAt: Date };
};

/** Lignes prises en compte : celles de la société datées dans l'exercice (même périmètre que le tableau de révision). */
export function accountReviewLinesWhere(
  societyId: string,
  fiscalYear: { startDate: Date; endDate: Date },
  accountIds?: string[],
) {
  return {
    account: { societyId },
    journalEntry: { societyId, entryDate: fiscalYearDateRange(fiscalYear) },
    ...(accountIds ? { accountId: { in: accountIds } } : {}),
  };
}

export const ACCOUNT_REVIEW_LINE_SELECT = {
  id: true,
  accountId: true,
  debit: true,
  credit: true,
  journalEntry: { select: { entryDate: true, updatedAt: true } },
} as const;

function toCents(value: number): number {
  return Math.round(value * 100);
}

const EMPTY_HASH = createHash("sha256").update("").digest("hex");

export function emptyMovementFingerprint(): AccountMovementFingerprint {
  return {
    version: ACCOUNT_REVIEW_FINGERPRINT_VERSION,
    debitCents: 0,
    creditCents: 0,
    balanceCents: 0,
    lineCount: 0,
    lastMovementAt: null,
    hash: EMPTY_HASH,
  };
}

/** Calcule l'empreinte de chaque compte présent dans les lignes. */
export function computeAccountMovementFingerprints(
  lines: FingerprintLine[],
): Map<string, AccountMovementFingerprint> {
  const grouped = new Map<string, FingerprintLine[]>();
  for (const line of lines) {
    const list = grouped.get(line.accountId) ?? [];
    list.push(line);
    grouped.set(line.accountId, list);
  }

  const result = new Map<string, AccountMovementFingerprint>();
  for (const [accountId, accountLines] of grouped) {
    let debitCents = 0;
    let creditCents = 0;
    let lastMovement = 0;
    const parts: string[] = [];
    for (const line of accountLines) {
      const debit = toCents(line.debit);
      const credit = toCents(line.credit);
      debitCents += debit;
      creditCents += credit;
      lastMovement = Math.max(lastMovement, line.journalEntry.updatedAt.getTime());
      parts.push(`${line.id}|${debit}|${credit}|${toAccountingDateKey(line.journalEntry.entryDate)}`);
    }
    parts.sort();
    result.set(accountId, {
      version: ACCOUNT_REVIEW_FINGERPRINT_VERSION,
      debitCents,
      creditCents,
      balanceCents: debitCents - creditCents,
      lineCount: accountLines.length,
      lastMovementAt: lastMovement > 0 ? new Date(lastMovement).toISOString() : null,
      hash: createHash("sha256").update(parts.join("\n")).digest("hex"),
    });
  }
  return result;
}

/** Lit une empreinte stockée (JSON) ; `null` si absente ou illisible. */
export function parseStoredFingerprint(value: unknown): AccountMovementFingerprint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const numbers = ["debitCents", "creditCents", "balanceCents", "lineCount"] as const;
  if (numbers.some((key) => typeof v[key] !== "number" || !Number.isFinite(v[key]))) return null;
  if (typeof v.hash !== "string" || v.hash.length === 0) return null;
  return {
    version: typeof v.version === "number" ? v.version : ACCOUNT_REVIEW_FINGERPRINT_VERSION,
    debitCents: v.debitCents as number,
    creditCents: v.creditCents as number,
    balanceCents: v.balanceCents as number,
    lineCount: v.lineCount as number,
    lastMovementAt: typeof v.lastMovementAt === "string" ? v.lastMovementAt : null,
    hash: v.hash,
  };
}

export function sameMovements(a: AccountMovementFingerprint, b: AccountMovementFingerprint): boolean {
  return (
    a.debitCents === b.debitCents &&
    a.creditCents === b.creditCents &&
    a.balanceCents === b.balanceCents &&
    a.lineCount === b.lineCount &&
    a.hash === b.hash
  );
}

/** Compare l'empreinte mémorisée à la validation et les mouvements actuels. */
export function reviewFreshness(
  stored: unknown,
  current: AccountMovementFingerprint,
): ReviewFreshness {
  const parsed = parseStoredFingerprint(stored);
  if (!parsed) return "NO_FINGERPRINT";
  return sameMovements(parsed, current) ? "CURRENT" : "MOVEMENTS_CHANGED";
}

type LineReader = {
  journalEntryLine: { findMany: typeof prisma.journalEntryLine.findMany };
};

/** Charge les empreintes actuelles des comptes (tous, ou ceux listés) sur l'exercice. */
export async function loadAccountMovementFingerprints(
  db: LineReader,
  societyId: string,
  fiscalYear: { startDate: Date; endDate: Date },
  accountIds?: string[],
): Promise<Map<string, AccountMovementFingerprint>> {
  if (accountIds && accountIds.length === 0) return new Map();
  const lines = (await db.journalEntryLine.findMany({
    where: accountReviewLinesWhere(societyId, fiscalYear, accountIds),
    select: ACCOUNT_REVIEW_LINE_SELECT,
  })) ?? [];
  return computeAccountMovementFingerprints(lines);
}
