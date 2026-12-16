/**
 * Finalisation de la clôture d'un exercice (audit externe du 16/12/2026, A296
 * et A297). Pas de "use server" : helpers appelés par les actions, avec le
 * client de transaction de la clôture.
 *
 * Une clôture complète, c'est, dans UNE transaction sous le verrou de
 * l'exercice (`SELECT … FOR UPDATE` sur FiscalYear) :
 * 1. l'exercice marqué clôturé et ses écritures verrouillées (`CLOTUREE`) ;
 * 2. un numéro FEC (`fecEcritureNum`) attribué à chaque écriture validée ;
 * 3. chaque ligne de ces écritures figée (`fecFrozenRow`) : libellés de compte
 *    et de compte auxiliaire, lettrage, tels qu'au jour de la clôture.
 * Une panne à n'importe quelle étape annule tout : l'exercice reste ouvert,
 * rien n'est numéroté (avant, la numérotation suivait la transaction et une
 * panne laissait un exercice clos avec un FEC provisoire, sans reprise).
 *
 * Reprise (exercices clos par l'ancien code, ou figement jamais fait) :
 * `finalizeClosedFiscalYear` est idempotente. Elle ne renumérote jamais une
 * écriture déjà numérotée ni ne réécrit une ligne déjà figée : les écritures
 * sans numéro reçoivent les numéros suivant le plus grand numéro existant
 * (ordre date comptable puis création), seules les lignes non figées sont
 * figées. Montants, libellés et statuts de validation ne sont jamais modifiés.
 */

import type { Prisma } from "@/generated/prisma/client";
import { fiscalYearDateRange } from "@/lib/accounting-dates";
import { computeFecRowsToFreeze } from "@/lib/fec-export";
import { formatFecEcritureNum } from "@/lib/fec-numbering";

type Db = Prisma.TransactionClient;

/** Taille des lots d'UPDATE en masse (paramètres tableau). */
const BULK_CHUNK = 2000;

/**
 * Numéros FEC des écritures validées de l'exercice qui n'en ont pas.
 * Renvoie le nombre de numéros attribués. Idempotente.
 */
export async function assignMissingFecNumbers(
  db: Db,
  societyId: string,
  fiscalYearId: string
): Promise<number> {
  const entries = (await db.journalEntry.findMany({
    where: { societyId, fiscalYearId, isValidated: true },
    select: { id: true, fecEcritureNum: true },
    orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  })) ?? [];
  let max = 0;
  for (const entry of entries) {
    if (entry.fecEcritureNum && /^\d+$/.test(entry.fecEcritureNum)) {
      max = Math.max(max, Number(entry.fecEcritureNum));
    }
  }
  const missing = entries.filter((entry) => !entry.fecEcritureNum);
  if (missing.length === 0) return 0;

  const ids = missing.map((entry) => entry.id);
  const numbers = missing.map((_, index) => formatFecEcritureNum(max + index + 1));
  for (let start = 0; start < ids.length; start += BULK_CHUNK) {
    const chunkIds = ids.slice(start, start + BULK_CHUNK);
    const chunkNumbers = numbers.slice(start, start + BULK_CHUNK);
    // Écriture conditionnelle : une écriture numérotée entre-temps garde son numéro.
    await db.$executeRaw`
      UPDATE "JournalEntry" AS e
      SET "fecEcritureNum" = v.num
      FROM unnest(${chunkIds}::text[], ${chunkNumbers}::text[]) AS v(id, num)
      WHERE e."id" = v.id AND e."societyId" = ${societyId} AND e."fecEcritureNum" IS NULL`;
  }
  return missing.length;
}

/**
 * Fige les lignes FEC des écritures numérotées de l'exercice (A297).
 * Renvoie le nombre de lignes figées. Idempotente : une ligne déjà figée
 * n'est jamais réécrite.
 */
export async function freezeFecRowsForFiscalYear(
  db: Db,
  societyId: string,
  fiscalYearId: string
): Promise<number> {
  const rows = await computeFecRowsToFreeze(db, societyId, fiscalYearId);
  if (rows.length === 0) return 0;
  for (let start = 0; start < rows.length; start += BULK_CHUNK) {
    const chunk = rows.slice(start, start + BULK_CHUNK);
    const ids = chunk.map((row) => row.lineId);
    const values = chunk.map((row) => row.row);
    await db.$executeRaw`
      UPDATE "JournalEntryLine" AS l
      SET "fecFrozenRow" = v.row
      FROM unnest(${ids}::text[], ${values}::text[]) AS v(id, row)
      WHERE l."id" = v.id AND l."fecFrozenRow" IS NULL`;
  }
  return rows.length;
}

export type FiscalYearFinalization = {
  lockedEntries: number;
  numberedEntries: number;
  frozenLines: number;
};

/**
 * Étapes 1 (verrouillage des écritures), 2 et 3 pour un exercice déjà marqué
 * clôturé. À appeler dans la transaction qui tient le verrou de l'exercice.
 */
export async function finalizeClosedFiscalYear(
  db: Db,
  societyId: string,
  fiscalYearId: string
): Promise<FiscalYearFinalization> {
  const locked = await db.journalEntry.updateMany({
    where: { societyId, fiscalYearId, status: { not: "CLOTUREE" } },
    data: { status: "CLOTUREE" },
  });
  const numberedEntries = await assignMissingFecNumbers(db, societyId, fiscalYearId);
  const frozenLines = await freezeFecRowsForFiscalYear(db, societyId, fiscalYearId);
  return { lockedEntries: locked?.count ?? 0, numberedEntries, frozenLines };
}

export function hasFinalizationWork(result: FiscalYearFinalization): boolean {
  return result.lockedEntries + result.numberedEntries + result.frozenLines > 0;
}

export type CloseFinalizationStatus = {
  /** Écritures de l'exercice clos qui ne sont pas verrouillées (`CLOTUREE`). */
  unlockedEntries: number;
  /** Écritures validées sans numéro FEC (FEC provisoire). */
  unnumberedEntries: number;
  /** Lignes d'écritures numérotées de l'exercice non figées. */
  unfrozenLines: number;
  pending: boolean;
};

/**
 * État de finalisation d'un exercice clos, pour l'afficher (« Clôture à
 * reprendre ») et proposer la reprise. Le périmètre des lignes est celui de
 * l'export FEC de l'exercice (dates comptables de l'exercice).
 */
export async function loadCloseFinalizationStatus(
  db: Db,
  societyId: string,
  fiscalYear: { id: string; startDate: Date; endDate: Date }
): Promise<CloseFinalizationStatus> {
  const range = fiscalYearDateRange(fiscalYear);
  const [unlockedEntries, unnumberedEntries, unfrozen] = await Promise.all([
    db.journalEntry.count({
      where: { societyId, fiscalYearId: fiscalYear.id, status: { not: "CLOTUREE" } },
    }),
    db.journalEntry.count({
      where: { societyId, fiscalYearId: fiscalYear.id, isValidated: true, fecEcritureNum: null },
    }),
    // Colonne lue en SQL brut : le client Prisma local peut précéder le schéma.
    db.$queryRaw<Array<{ count: bigint | number }>>`
      SELECT COUNT(*) AS count
      FROM "JournalEntryLine" l
      JOIN "JournalEntry" e ON e."id" = l."journalEntryId"
      WHERE e."societyId" = ${societyId}
        AND e."fecEcritureNum" IS NOT NULL
        AND e."entryDate" >= ${range.gte} AND e."entryDate" < ${range.lt}
        AND l."fecFrozenRow" IS NULL`,
  ]);
  const unfrozenLines = Number(unfrozen?.[0]?.count ?? 0);
  const status = {
    unlockedEntries: unlockedEntries ?? 0,
    unnumberedEntries: unnumberedEntries ?? 0,
    unfrozenLines,
  };
  return {
    ...status,
    pending: status.unlockedEntries + status.unnumberedEntries + status.unfrozenLines > 0,
  };
}
