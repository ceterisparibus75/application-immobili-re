"use server";

/**
 * Résolution manuelle des JournalEntry orphelines (fiscalYearId NULL).
 *
 * Contexte : la migration 20261007200000_journal_entry_fiscal_year_backfill
 * rattache automatiquement les écritures orphelines au FiscalYear qui couvre
 * leur entryDate. Il reste des cas où aucun exercice n'existe pour une date
 * donnée (ex: écritures historiques pré-création de l'exercice correspondant).
 *
 * Cette action admin permet soit de rattacher les orphelines à un FiscalYear
 * existant choisi explicitement, soit de créer un nouvel exercice couvrant
 * la plage [date min, date max] des orphelines d'une société.
 *
 * Rôle requis : ADMIN_SOCIETE (par société), SUPER_ADMIN voit toutes les
 * sociétés accessibles.
 */

import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { ForbiddenError } from "@/lib/permissions";
import type { ActionResult } from "@/actions/society";
import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { fiscalYearDateRange, formatAccountingDate } from "@/lib/accounting-dates";
import { lockFiscalYearForWrite } from "@/lib/accounting-period";
import {
  coveringFiscalYearBounds,
  findFiscalYearOverlapError,
  lockSocietyFiscalYears,
  validateFiscalYearBounds,
} from "@/lib/fiscal-year-period";

export type OrphanEntry = {
  id: string;
  entryDate: Date;
  journalType: string;
  piece: string | null;
  label: string;
};

export type OrphanGroup = {
  societyId: string;
  societyName: string;
  /** Nombre TOTAL d'orphelines de la société (pas seulement celles affichées). */
  count: number;
  /** Bornes calculées sur TOUTES les orphelines de la société (A579). */
  minDate: Date;
  maxDate: Date;
  /** Exercice que « Créer et rattacher » créerait (`coveringFiscalYearBounds`). */
  coveringYear: number;
  coveringStartDate: Date;
  coveringEndDate: Date;
  /** Détail affiché : les plus anciennes, au plus `ORPHAN_DETAIL_LIMIT`. */
  entries: OrphanEntry[];
};

/** Périmètre affiché à l'utilisateur, revérifié à la confirmation (A579). */
export type OrphanPerimeter = {
  count: number;
  /** ISO 8601, tel que reçu de `listOrphanJournalEntries`. */
  minDate: string;
  maxDate: string;
};

/** Nombre maximal d'écritures détaillées par société (garde-fou mémoire). */
const ORPHAN_DETAIL_LIMIT = 500;

class OrphanAttachError extends Error {}

const CONCURRENT_OPERATION_MESSAGE =
  "Une autre opération sur les écritures de cette société était en cours : rien n'a été modifié. Recommencez.";

/**
 * Interblocage (40P01) ou conflit d'écriture signalé par PostgreSQL : la
 * transaction a été annulée en entier, l'utilisateur peut recommencer
 * (relecture R17). Formes relevées avec Prisma 7 et `@prisma/adapter-pg`
 * (relecture R18) :
 * - requête brute (`$queryRaw`) : `P2010`, code PostgreSQL dans
 *   `meta.driverAdapterError.cause.code` ;
 * - requête du client (`updateMany`…) : `DriverAdapterError`, code dans
 *   `cause.code` ;
 * - `P2034` : conflit d'écriture (40001, sérialisation) — jamais un
 *   interblocage, que l'adaptateur ne traduit pas en P2034 (relecture R19).
 * Le message (« 40P01 », « deadlock detected ») sert de secours.
 */
function isConcurrentOperationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const known = error as Error & {
    code?: unknown;
    meta?: { driverAdapterError?: { cause?: { code?: unknown } | null } | null } | null;
    cause?: unknown;
  };
  if (known.code === "P2034" || known.code === "40P01") return true;
  if (known.meta?.driverAdapterError?.cause?.code === "40P01") return true;
  const cause = known.cause as { code?: unknown } | undefined;
  if (cause?.code === "40P01") return true;
  return /40P01|deadlock detected/i.test(error.message);
}

/** Taille des lots de `updateMany` (limite de paramètres d'une requête). */
const ATTACH_BATCH_SIZE = 5000;

/**
 * Rattache à l'exercice les orphelines DÉJÀ verrouillées (`ids`), par lots,
 * en ne touchant que celles encore orphelines et datées dans `range`.
 */
async function attachLockedOrphans(
  tx: Prisma.TransactionClient,
  societyId: string,
  ids: string[],
  fiscalYearId: string,
  range: { gte: Date; lt: Date },
): Promise<number> {
  let count = 0;
  for (let start = 0; start < ids.length; start += ATTACH_BATCH_SIZE) {
    const batch = ids.slice(start, start + ATTACH_BATCH_SIZE);
    const updated = await tx.journalEntry.updateMany({
      where: { societyId, fiscalYearId: null, id: { in: batch }, entryDate: range },
      data: { fiscalYearId },
    });
    count += updated.count;
  }
  return count;
}

/** Plus petite et plus grande date, sans étaler un tableau (aucune limite de taille). */
function dateBounds(dates: Date[]): { minDate: Date; maxDate: Date } {
  let min = Infinity;
  let max = -Infinity;
  for (const date of dates) {
    const time = new Date(date).getTime();
    if (time < min) min = time;
    if (time > max) max = time;
  }
  return { minDate: new Date(min), maxDate: new Date(max) };
}

/**
 * Liste les orphelines groupées par société. Un ADMIN_SOCIETE ne voit que sa
 * société ; un SUPER_ADMIN voit toutes celles où il a au moins un accès.
 *
 * A579 (audit du 17/12/2026) : totaux et bornes calculés par société sur
 * TOUTES les orphelines (`groupBy`) avant la pagination du détail. Avant, un
 * plafond global de 2 000 lignes tronquait le nombre et la date de fin
 * affichés, alors que « Créer et rattacher » portait sur toutes.
 */
export async function listOrphanJournalEntries(): Promise<ActionResult<OrphanGroup[]>> {
  try {
    const context = await requireAuthenticatedActionContext();

    // Sociétés accessibles au user (filtre scope). On ne liste QUE celles où
    // il est au moins ADMIN_SOCIETE — pas de leak inter-société.
    const memberships = await prisma.userSociety.findMany({
      where: {
        userId: context.userId,
        role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] },
      },
      select: { societyId: true },
    });
    const allowedSocietyIds = memberships.map((m) => m.societyId);
    if (allowedSocietyIds.length === 0) {
      return { success: true, data: [] };
    }

    const totals = await prisma.journalEntry.groupBy({
      by: ["societyId"],
      where: { fiscalYearId: null, societyId: { in: allowedSocietyIds } },
      _count: { _all: true },
      _min: { entryDate: true },
      _max: { entryDate: true },
      orderBy: { societyId: "asc" },
    });
    const withOrphans = totals.filter(
      (row) => row._count._all > 0 && row._min.entryDate && row._max.entryDate
    );
    if (withOrphans.length === 0) return { success: true, data: [] };

    const societies = await prisma.society.findMany({
      where: { id: { in: withOrphans.map((row) => row.societyId) } },
      select: { id: true, name: true },
    });
    const nameById = new Map(societies.map((society) => [society.id, society.name]));

    // Détail : une seule requête, au plus ORPHAN_DETAIL_LIMIT écritures par
    // société (les plus anciennes), quel que soit le nombre de sociétés.
    const detailRows = (await prisma.$queryRaw<Array<OrphanEntry & { societyId: string }>>`
      SELECT "id", "societyId", "entryDate", "journalType"::text AS "journalType", "piece", "label"
      FROM (
        SELECT "id", "societyId", "entryDate", "journalType", "piece", "label",
          ROW_NUMBER() OVER (PARTITION BY "societyId" ORDER BY "entryDate", "id") AS "rank"
        FROM "JournalEntry"
        WHERE "fiscalYearId" IS NULL
          AND "societyId" IN (${Prisma.join(withOrphans.map((row) => row.societyId))})
      ) AS ranked
      WHERE "rank" <= ${ORPHAN_DETAIL_LIMIT}
      ORDER BY "societyId", "entryDate", "id"`) ?? [];
    const detailBySociety = new Map<string, OrphanEntry[]>();
    for (const detail of detailRows) {
      const list = detailBySociety.get(detail.societyId) ?? [];
      list.push({
        id: detail.id,
        entryDate: new Date(detail.entryDate),
        journalType: detail.journalType,
        piece: detail.piece,
        label: detail.label,
      });
      detailBySociety.set(detail.societyId, list);
    }

    const groups: OrphanGroup[] = [];
    for (const row of withOrphans) {
      const minDate = row._min.entryDate as Date;
      const maxDate = row._max.entryDate as Date;
      const covering = coveringFiscalYearBounds(minDate, maxDate);
      groups.push({
        societyId: row.societyId,
        societyName: nameById.get(row.societyId) ?? "—",
        count: row._count._all,
        minDate,
        maxDate,
        coveringYear: covering.year,
        coveringStartDate: covering.startDate,
        coveringEndDate: covering.endDate,
        entries: detailBySociety.get(row.societyId) ?? [],
      });
    }

    return { success: true, data: groups };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[listOrphanJournalEntries]", error);
    return { success: false, error: "Erreur lors du chargement des orphelines" };
  }
}

/**
 * Rattache toutes les orphelines d'une société à un FiscalYear existant.
 * Ne modifie que les orphelines (fiscalYearId NULL) — pas de risque de
 * ré-affecter des écritures déjà rattachées.
 */
export async function attachOrphansToFiscalYear(
  societyId: string,
  fiscalYearId: string,
): Promise<ActionResult<{ updated: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "comptabilite", permission: "write" });

    const fy = await prisma.fiscalYear.findFirst({
      where: { id: fiscalYearId, societyId },
      select: { id: true, year: true, isClosed: true, startDate: true, endDate: true },
    });
    if (!fy) return { success: false, error: "Exercice introuvable pour cette société" };
    if (fy.isClosed) {
      return {
        success: false,
        error: "Impossible de rattacher à un exercice clos. Choisissez un exercice ouvert.",
      };
    }

    // Relecture du chantier A294 : exercice verrouillé (FOR SHARE) et relu
    // dans la transaction ; seules les orphelines DATÉES dans l'exercice y
    // sont rattachées (ensemble unique des écritures d'un exercice, A3) — avant,
    // toutes les orphelines l'étaient, quelle que soit leur date.
    // Relecture R17 : même ordre de verrous que la création d'un exercice
    // couvrant — société (FOR NO KEY UPDATE), exercice (FOR SHARE), puis les
    // orphelines visées par un seul FOR UPDATE trié par id. Le `updateMany`
    // non trié verrouillait les lignes dans l'ordre de l'index et
    // interbloquait (40P01) avec « Créer et rattacher ».
    const range = fiscalYearDateRange(fy);
    const result = await prisma.$transaction(async (tx) => {
      await lockSocietyFiscalYears(tx, societyId);
      if ((await lockFiscalYearForWrite(tx, fy.id)) === true) return null;
      const orphans = (await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "JournalEntry"
        WHERE "societyId" = ${societyId} AND "fiscalYearId" IS NULL
          AND "entryDate" >= ${range.gte} AND "entryDate" < ${range.lt}
        ORDER BY "id"
        FOR UPDATE`) ?? [];
      if (orphans.length === 0) return { count: 0 };
      const count = await attachLockedOrphans(tx, societyId, orphans.map((orphan) => orphan.id), fiscalYearId, range);
      return { count };
    });
    if (!result) {
      return { success: false, error: "Impossible de rattacher à un exercice clos. Choisissez un exercice ouvert." };
    }
    if (result.count === 0) {
      return {
        success: false,
        error: `Aucune écriture orpheline n'est datée dans l'exercice ${fy.year} : choisissez l'exercice qui couvre leurs dates ou créez-le.`,
      };
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "JournalEntry",
      entityId: fiscalYearId,
      details: {
        action: "attach_orphans_to_fiscal_year",
        fiscalYearId,
        fiscalYear: fy.year,
        count: result.count,
      },
    });

    revalidatePath("/comptabilite/orphelines");
    revalidatePath("/comptabilite");
    return { success: true, data: { updated: result.count } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (isConcurrentOperationError(error)) return { success: false, error: CONCURRENT_OPERATION_MESSAGE };
    console.error("[attachOrphansToFiscalYear]", error);
    return { success: false, error: "Erreur lors du rattachement" };
  }
}

function parsePerimeter(expected: OrphanPerimeter | undefined): {
  count: number;
  minTime: number;
  maxTime: number;
} | null {
  if (!expected || !Number.isInteger(expected.count) || expected.count <= 0) return null;
  const minTime = new Date(expected.minDate).getTime();
  const maxTime = new Date(expected.maxDate).getTime();
  if (!Number.isFinite(minTime) || !Number.isFinite(maxTime) || minTime > maxTime) return null;
  return { count: expected.count, minTime, maxTime };
}

/**
 * Crée un nouveau FiscalYear qui couvre la plage [date min, date max] des
 * orphelines d'une société, puis les rattache à ce nouvel exercice.
 *
 * Le "year" du FiscalYear est l'année (jour civil de Paris) de la date min —
 * si ça entre en conflit avec un exercice existant (contrainte @@unique
 * societyId+year), on retourne une erreur explicite demandant à l'admin de
 * choisir "attacher à l'existant".
 *
 * Audit du 17/12/2026 :
 * - A578 : années et bornes en jours civils de Paris (`coveringFiscalYearBounds`),
 *   orphelines relues DANS la transaction et rattachement limité à la période
 *   de l'exercice créé ;
 * - A579 : `expected` = périmètre affiché (nombre, première et dernière date) ;
 *   s'il a changé entre l'affichage et la confirmation, rien n'est créé.
 * Verrous : société (`FOR NO KEY UPDATE`, sérialise les créations d'exercice),
 * puis les orphelines (un seul `FOR UPDATE`, trié par id).
 */
export async function createCoveringFiscalYearAndAttach(
  societyId: string,
  expected: OrphanPerimeter,
): Promise<ActionResult<{ fiscalYearId: string; year: number; attached: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "comptabilite", permission: "write" });

    const perimeter = parsePerimeter(expected);
    if (!perimeter) {
      return {
        success: false,
        error: "Périmètre des écritures orphelines manquant ou invalide : actualisez la page puis recommencez.",
      };
    }

    const result = await prisma.$transaction(async (tx) => {
      // Contrôle refait sous verrou de la société (A121) : une création
      // d'exercice simultanée ne peut pas glisser un chevauchement.
      await lockSocietyFiscalYears(tx, societyId);
      const orphans = await tx.$queryRaw<{ id: string; entryDate: Date }[]>`
        SELECT "id", "entryDate" FROM "JournalEntry"
        WHERE "societyId" = ${societyId} AND "fiscalYearId" IS NULL
        ORDER BY "id"
        FOR UPDATE`;
      if (!orphans || orphans.length === 0) {
        return { error: "Aucune orpheline à rattacher pour cette société" } as const;
      }
      const { minDate, maxDate } = dateBounds(orphans.map((orphan) => orphan.entryDate));
      if (
        orphans.length !== perimeter.count ||
        minDate.getTime() !== perimeter.minTime ||
        maxDate.getTime() !== perimeter.maxTime
      ) {
        return {
          error:
            `Les écritures orphelines ont changé depuis l'affichage : ${orphans.length} écriture(s) ` +
            `du ${formatAccountingDate(minDate)} au ${formatAccountingDate(maxDate)}. ` +
            "Actualisez la page et vérifiez le périmètre avant de recommencer.",
        } as const;
      }

      const { year, startDate, endDate } = coveringFiscalYearBounds(minDate, maxDate);
      const boundsError = validateFiscalYearBounds({ startDate, endDate });
      if (boundsError) return { error: boundsError } as const;

      // Évite les conflits avec les exercices existants (même année ou
      // période qui chevauche). On refuse plutôt que créer un chevauchement.
      const sameYear = await tx.fiscalYear.findFirst({
        where: { societyId, year },
        select: { year: true },
      });
      const overlapError = sameYear
        ? `Un exercice existant (${sameYear.year}) porte déjà cette année.`
        : await findFiscalYearOverlapError(tx, societyId, { startDate, endDate });
      if (overlapError) {
        return {
          error: `${overlapError} Utilisez « Rattacher à un exercice existant » plutôt que d'en créer un nouveau.`,
        } as const;
      }

      const fy = await tx.fiscalYear.create({
        data: { societyId, year, startDate, endDate },
      });
      const ids = orphans.map((orphan) => orphan.id);
      const updated = await attachLockedOrphans(tx, societyId, ids, fy.id, fiscalYearDateRange(fy));
      if (updated !== ids.length) {
        // Impossible sous verrou, sauf incohérence : on annule tout.
        throw new OrphanAttachError(
          `Rattachement incomplet (${updated} sur ${ids.length}) : rien n'a été modifié.`
        );
      }
      return { fy, year, startDate, endDate, updated };
    });
    if ("error" in result) return { success: false, error: result.error };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "FiscalYear",
      entityId: result.fy.id,
      details: {
        action: "create_covering_fy_and_attach",
        year: result.year,
        startDate: result.startDate.toISOString(),
        endDate: result.endDate.toISOString(),
        orphansAttached: result.updated,
      },
    });

    revalidatePath("/comptabilite/orphelines");
    revalidatePath("/comptabilite");
    return { success: true, data: { fiscalYearId: result.fy.id, year: result.year, attached: result.updated } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof OrphanAttachError) return { success: false, error: error.message };
    if (isConcurrentOperationError(error)) return { success: false, error: CONCURRENT_OPERATION_MESSAGE };
    console.error("[createCoveringFiscalYearAndAttach]", error);
    return { success: false, error: "Erreur lors de la création de l'exercice couvrant" };
  }
}

/**
 * Liste les FiscalYear ouverts d'une société (pour le select de l'UI).
 */
export async function listOpenFiscalYears(
  societyId: string,
): Promise<ActionResult<Array<{ id: string; year: number; startDate: Date; endDate: Date }>>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "comptabilite", permission: "read" });

    const years = await prisma.fiscalYear.findMany({
      where: { societyId, isClosed: false },
      select: { id: true, year: true, startDate: true, endDate: true },
      orderBy: { startDate: "desc" },
    });
    return { success: true, data: years };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[listOpenFiscalYears]", error);
    return { success: false, error: "Erreur lors du chargement des exercices" };
  }
}
