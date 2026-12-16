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
 * (ordre `compareForFecNumbering` : à-nouveaux puis ordre chronologique de
 * validation, A6), seules les lignes non figées sont figées. Montants,
 * libellés et statuts de validation ne sont jamais modifiés. Une écriture non
 * validée dans l'exercice bloque la finalisation (`FiscalYearFinalizationBlockedError`,
 * écritures citées) : elle n'est plus verrouillée d'office (relecture adverse
 * du 16/12/2026, A2).
 *
 * Ensemble unique d'écritures d'un exercice (A3) : `fiscalYearEntriesWhere`
 * (société + `fiscalYearId`), lu par la liste de contrôle, la numérotation, le
 * FEC d'un exercice, le figement et l'état de finalisation. La date comptable
 * d'une écriture appartient à son exercice (contrôlé à la saisie ; point
 * bloquant « Écritures hors exercice » à la clôture).
 */

import type { Prisma } from "@/generated/prisma/client";
import { formatAccountingDate } from "@/lib/accounting-dates";
import { computeFecRowsToFreeze } from "@/lib/fec-export";
import { compareForFecNumbering, formatFecEcritureNum } from "@/lib/fec-numbering";

type Db = Prisma.TransactionClient;

/** Ensemble unique des écritures d'un exercice (A3). */
export function fiscalYearEntriesWhere(societyId: string, fiscalYearId: string) {
  return { societyId, fiscalYearId };
}

/** Écritures non validées dans un exercice clos : finalisation refusée (A2). */
export class FiscalYearFinalizationBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FiscalYearFinalizationBlockedError";
  }
}

const UNVALIDATED_ENTRY_WHERE = { OR: [{ isValidated: false }, { status: "BROUILLON" as const }] };

async function assertNoUnvalidatedEntries(db: Db, societyId: string, fiscalYearId: string): Promise<void> {
  const where = { ...fiscalYearEntriesWhere(societyId, fiscalYearId), ...UNVALIDATED_ENTRY_WHERE };
  const total = (await db.journalEntry.count({ where })) ?? 0;
  if (total === 0) return;
  const sample = (await db.journalEntry.findMany({
    where,
    select: { id: true, piece: true, label: true, entryDate: true },
    orderBy: [{ entryDate: "asc" }, { id: "asc" }],
    take: 10,
  })) ?? [];
  const listed = sample
    .map((entry) => {
      const name = entry.piece?.trim() ? `pièce ${entry.piece.trim()}` : entry.label?.trim() ? `« ${entry.label.trim()} »` : `écriture ${entry.id}`;
      return `${name} du ${formatAccountingDate(entry.entryDate)}`;
    })
    .join(" ; ");
  throw new FiscalYearFinalizationBlockedError(
    `${total} écriture(s) non validée(s) dans l'exercice : ${listed}${total > sample.length ? " ; …" : ""}. ` +
      "Une écriture non validée n'est ni verrouillée ni numérotée d'office : faites-la valider ou régulariser par l'expert-comptable, puis reprenez la clôture."
  );
}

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
  const entries = ((await db.journalEntry.findMany({
    where: { ...fiscalYearEntriesWhere(societyId, fiscalYearId), isValidated: true },
    select: { id: true, fecEcritureNum: true, journalType: true, validatedAt: true, entryDate: true, createdAt: true },
  })) ?? []).slice().sort(compareForFecNumbering);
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
  let written = 0;
  for (let start = 0; start < ids.length; start += BULK_CHUNK) {
    const chunkIds = ids.slice(start, start + BULK_CHUNK);
    const chunkNumbers = numbers.slice(start, start + BULK_CHUNK);
    // Écriture conditionnelle : une écriture numérotée entre-temps garde son numéro.
    const count = await db.$executeRaw`
      UPDATE "JournalEntry" AS e
      SET "fecEcritureNum" = v.num
      FROM unnest(${chunkIds}::text[], ${chunkNumbers}::text[]) AS v(id, num)
      WHERE e."id" = v.id AND e."societyId" = ${societyId} AND e."fecEcritureNum" IS NULL`;
    written += Number(count ?? 0);
  }
  // Toutes les écritures sont sous le verrou exclusif de l'exercice : un écart
  // signale une numérotation concurrente, qui laisserait des trous.
  if (written !== missing.length) {
    throw new Error(`Numérotation FEC incomplète : ${written} écriture(s) numérotée(s) sur ${missing.length}`);
  }
  return written;
}

/** Lignes des écritures numérotées de l'exercice encore non figées (SQL brut : colonne hors client local). */
async function countUnfrozenLines(db: Db, societyId: string, fiscalYearId: string): Promise<number> {
  const rows = await db.$queryRaw<Array<{ count: bigint | number }>>`
    SELECT COUNT(*) AS count
    FROM "JournalEntryLine" l
    JOIN "JournalEntry" e ON e."id" = l."journalEntryId"
    WHERE e."societyId" = ${societyId}
      AND e."fiscalYearId" = ${fiscalYearId}
      AND e."fecEcritureNum" IS NOT NULL
      AND l."fecFrozenRow" IS NULL`;
  return Number(rows?.[0]?.count ?? 0);
}

/**
 * Fige les lignes FEC des écritures numérotées de l'exercice (A297).
 * Renvoie le nombre de lignes figées. Idempotente : une ligne déjà figée
 * n'est jamais réécrite. Contrôlée (relecture R6) : le nombre de lignes
 * écrites doit égaler le nombre de lignes à figer, et plus aucune ligne
 * numérotée ne doit rester non figée ; sinon erreur, la transaction de
 * clôture est annulée.
 */
export async function freezeFecRowsForFiscalYear(
  db: Db,
  societyId: string,
  fiscalYearId: string
): Promise<number> {
  const rows = await computeFecRowsToFreeze(db, societyId, fiscalYearId);
  if (rows.length === 0) return 0;
  let written = 0;
  for (let start = 0; start < rows.length; start += BULK_CHUNK) {
    const chunk = rows.slice(start, start + BULK_CHUNK);
    const ids = chunk.map((row) => row.lineId);
    const values = chunk.map((row) => row.row);
    const count = await db.$executeRaw`
      UPDATE "JournalEntryLine" AS l
      SET "fecFrozenRow" = v.row
      FROM unnest(${ids}::text[], ${values}::text[]) AS v(id, row)
      WHERE l."id" = v.id AND l."fecFrozenRow" IS NULL`;
    written += Number(count ?? 0);
  }
  if (written !== rows.length) {
    throw new Error(`Figement FEC incomplet : ${written} ligne(s) figée(s) sur ${rows.length}`);
  }
  const remaining = await countUnfrozenLines(db, societyId, fiscalYearId);
  if (remaining > 0) {
    throw new Error(`Figement FEC incomplet : ${remaining} ligne(s) d'écritures numérotées restent non figées`);
  }
  return written;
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
  await assertNoUnvalidatedEntries(db, societyId, fiscalYearId);
  const locked = await db.journalEntry.updateMany({
    where: { ...fiscalYearEntriesWhere(societyId, fiscalYearId), isValidated: true, status: { not: "CLOTUREE" } },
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
  /** Écritures sans numéro FEC, validées ou non, `CLOTUREE` comprises (FEC provisoire). */
  unnumberedEntries: number;
  /** Écritures non validées (statut quelconque, `CLOTUREE` comprises) : reprise refusée tant qu'elles existent. */
  unvalidatedEntries: number;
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
  fiscalYear: { id: string }
): Promise<CloseFinalizationStatus> {
  const base = fiscalYearEntriesWhere(societyId, fiscalYear.id);
  const [unlockedEntries, unnumberedEntries, unvalidatedEntries, unfrozenLines] = await Promise.all([
    db.journalEntry.count({ where: { ...base, status: { not: "CLOTUREE" } } }),
    db.journalEntry.count({ where: { ...base, fecEcritureNum: null } }),
    db.journalEntry.count({ where: { ...base, ...UNVALIDATED_ENTRY_WHERE } }),
    countUnfrozenLines(db, societyId, fiscalYear.id),
  ]);
  const status = {
    unlockedEntries: unlockedEntries ?? 0,
    unnumberedEntries: unnumberedEntries ?? 0,
    unvalidatedEntries: unvalidatedEntries ?? 0,
    unfrozenLines,
  };
  return {
    ...status,
    pending:
      status.unlockedEntries + status.unnumberedEntries + status.unvalidatedEntries + status.unfrozenLines > 0,
  };
}
