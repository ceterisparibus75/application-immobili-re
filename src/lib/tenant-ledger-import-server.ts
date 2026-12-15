import { createHash } from "crypto";
import type { Prisma } from "@/generated/prisma/client";
import { toAccountingDateKey } from "@/lib/accounting-dates";
import { toCents } from "@/lib/money-cents";
import {
  checkLedgerBalanceGaps,
  detectOpeningBalanceCents,
  findLedgerDuplicates,
  ledgerFingerprintPayload,
  previousIsoDay,
  type LedgerBalanceGap,
  type LedgerDuplicate,
  type LedgerImportLine,
} from "@/lib/tenant-ledger-import";
import type { ParsedTenantLedgerImport } from "@/actions/tenant-shared";

/**
 * Analyse serveur d'un relevé locataire avant import (A200, A201) — module
 * serveur SANS contrôle d'accès (jamais dans un fichier « use server ») :
 * l'appelant a déjà vérifié la société et le rôle.
 *
 * L'identifiant du lot est l'empreinte SHA-256 du contenu normalisé
 * (`releve-<sha256>`) : réimporter le même fichier pour le même locataire
 * retrouve le lot existant, sans colonne supplémentaire en base.
 */

export const LEDGER_BATCH_PREFIX = "releve-";

type Db = Pick<Prisma.TransactionClient, "tenantBalanceAdjustment">;
type ParsedLine = ParsedTenantLedgerImport["lines"][number];

/** Ligne validée par le schéma serveur → ligne en euros pour la logique pure. */
export function toLedgerLine(line: ParsedLine): LedgerImportLine {
  return {
    date: line.date,
    label: line.label,
    debit: line.debit / 100,
    credit: line.credit / 100,
    balanceAfter: line.balanceAfter === null ? undefined : line.balanceAfter / 100,
    reference: line.reference,
    periodLabel: line.periodLabel,
  };
}

export function ledgerBatchId(lines: ReadonlyArray<LedgerImportLine>): string {
  return LEDGER_BATCH_PREFIX + createHash("sha256").update(ledgerFingerprintPayload(lines)).digest("hex");
}

/** Lignes dans l'ordre chronologique (ordre du fichier conservé à date égale). */
export function chronological<T extends { date: string }>(lines: ReadonlyArray<T>): T[] {
  return lines
    .map((line, index) => ({ line, index }))
    .sort((a, b) => (a.line.date < b.line.date ? -1 : a.line.date > b.line.date ? 1 : a.index - b.index))
    .map(({ line }) => line);
}

export interface TenantLedgerImportAnalysis {
  batchId: string;
  existingBatch: { batchId: string; importedAt: string; lines: number } | null;
  duplicates: LedgerDuplicate[];
  balanceGaps: LedgerBalanceGap[];
  openingBalance: { date: string; amount: number } | null;
}

export async function analyzeTenantLedgerImport(
  db: Db,
  params: { societyId: string; tenantId: string; lines: ReadonlyArray<LedgerImportLine> },
): Promise<TenantLedgerImportAnalysis> {
  const { societyId, tenantId, lines } = params;
  const batchId = ledgerBatchId(lines);

  const [existingRows, accountRows] = await Promise.all([
    db.tenantBalanceAdjustment.findMany({
      where: { societyId, tenantId, importBatchId: batchId },
      select: { createdAt: true },
    }),
    db.tenantBalanceAdjustment.findMany({
      where: { societyId, tenantId },
      select: { dueDate: true, amount: true, label: true },
    }),
  ]);

  const existingBatch = existingRows.length > 0
    ? {
        batchId,
        importedAt: existingRows.reduce((min, r) => (r.createdAt < min ? r.createdAt : min), existingRows[0].createdAt).toISOString(),
        lines: existingRows.length,
      }
    : null;

  const duplicates = findLedgerDuplicates(
    lines,
    accountRows.map((r) => ({ day: toAccountingDateKey(r.dueDate), amountCents: toCents(r.amount), label: r.label })),
  );

  const ordered = chronological(lines.map((line, index) => ({ ...line, position: index + 1 })));
  const openingCents = detectOpeningBalanceCents(ordered);
  const balanceGaps = checkLedgerBalanceGaps(ordered, openingCents ?? 0);
  const openingBalance = openingCents !== null && ordered.length > 0
    ? { date: previousIsoDay(ordered[0].date), amount: openingCents / 100 }
    : null;

  return { batchId, existingBatch, duplicates, balanceGaps, openingBalance };
}
