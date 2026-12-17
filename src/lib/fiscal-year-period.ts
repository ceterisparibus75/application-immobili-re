/**
 * Bornes des exercices comptables (audit Codex du 17/12/2026, A121).
 *
 * Avant, la création d'un exercice ne contrôlait que l'unicité de l'année :
 * un exercice 2027 du 01/07/2026 au 30/06/2027 (qui chevauche 2026) ou un
 * exercice aux dates inversées étaient acceptés, et la recherche de
 * l'exercice d'une date (`findFirst`) devenait ambiguë.
 *
 * Règles, appliquées à toute création (et à toute future modification) :
 * - début au plus tard le jour de la fin ;
 * - durée de 24 mois au plus (premier exercice allongé, art. L.123-12 et
 *   R.123-178 du code de commerce : un exercice dure en principe 12 mois) ;
 * - aucun chevauchement avec un autre exercice de la même société.
 * Les bornes se comparent en jours civils de Paris (`accounting-dates.ts`).
 * Le contrôle de chevauchement se fait sous verrou de la société
 * (`lockSocietyFiscalYears`) dans la transaction de création : deux créations
 * simultanées sont sérialisées.
 */

import type { Prisma } from "@/generated/prisma/client";
import {
  formatAccountingDate,
  getAccountingDateParts,
  parisMidnight,
  startOfAccountingDay,
  startOfNextAccountingDay,
  toAccountingDateKey,
} from "@/lib/accounting-dates";

/** Durée maximale d'un exercice, en mois. */
export const MAX_FISCAL_YEAR_MONTHS = 24;

type Period = { startDate: Date; endDate: Date };

/**
 * Contrôle les bornes d'un exercice (sans accès à la base). Retourne le
 * message d'erreur à afficher, ou `null` si les bornes sont valables.
 */
export function validateFiscalYearBounds({ startDate, endDate }: Period): string | null {
  const startKey = toAccountingDateKey(startDate);
  const endKey = toAccountingDateKey(endDate);
  if (!startKey || !endKey) return "Dates de l'exercice invalides";
  if (startKey > endKey) {
    return `La date de début (${formatAccountingDate(startDate)}) est postérieure à la date de fin (${formatAccountingDate(endDate)})`;
  }
  const { year, month, day } = getAccountingDateParts(startDate);
  // Fin exclusive (lendemain du dernier jour) au plus tard 24 mois après le
  // premier jour : 01/01/2026 → 31/12/2027 est accepté, → 01/01/2028 non.
  const limit = parisMidnight(year, month + MAX_FISCAL_YEAR_MONTHS, day);
  if (startOfNextAccountingDay(endDate).getTime() > limit.getTime()) {
    return `Un exercice ne peut pas dépasser ${MAX_FISCAL_YEAR_MONTHS} mois (du ${formatAccountingDate(startDate)} au ${formatAccountingDate(endDate)})`;
  }
  return null;
}

/** Filtre Prisma des exercices dont la période chevauche `period` (jours de Paris). */
export function fiscalYearOverlapWhere(period: Period): {
  startDate: { lt: Date };
  endDate: { gte: Date };
} {
  return {
    startDate: { lt: startOfNextAccountingDay(period.endDate) },
    endDate: { gte: startOfAccountingDay(period.startDate) },
  };
}

type FiscalYearClient = Pick<Prisma.TransactionClient, "fiscalYear">;

/**
 * Cherche un autre exercice de la société qui chevauche `period`. Retourne le
 * message d'erreur citant l'exercice en conflit, ou `null`.
 */
export async function findFiscalYearOverlapError(
  client: FiscalYearClient,
  societyId: string,
  period: Period,
  excludeFiscalYearId?: string
): Promise<string | null> {
  const conflict = await client.fiscalYear.findFirst({
    where: {
      societyId,
      ...(excludeFiscalYearId ? { id: { not: excludeFiscalYearId } } : {}),
      ...fiscalYearOverlapWhere(period),
    },
    select: { year: true, startDate: true, endDate: true },
    orderBy: { startDate: "asc" },
  });
  if (!conflict) return null;
  return `Cette période chevauche l'exercice ${conflict.year} (du ${formatAccountingDate(conflict.startDate)} au ${formatAccountingDate(conflict.endDate)})`;
}

/**
 * Verrou de ligne sur la société, pris en début de transaction avant tout
 * contrôle de chevauchement : deux créations d'exercice simultanées pour la
 * même société s'exécutent l'une après l'autre. `FOR NO KEY UPDATE` ne bloque
 * pas les insertions qui référencent la société (factures, écritures…).
 */
export async function lockSocietyFiscalYears(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  societyId: string
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Society" WHERE "id" = ${societyId} FOR NO KEY UPDATE`;
}

/**
 * Bornes de l'exercice « couvrant » des écritures orphelines (A578, audit du
 * 17/12/2026) : du 1er janvier de l'année de la plus ancienne au 31 décembre
 * de l'année de la plus récente, années lues en jours civils de Paris — sur un
 * serveur UTC, une écriture du 1er janvier à 00 h 30 (Paris) tombait le 31
 * décembre précédent et créait l'exercice de l'année d'avant. Bornes stockées
 * à minuit UTC, comme `createFiscalYear` (jour civil identique à Paris).
 */
export function coveringFiscalYearBounds(
  minDate: Date,
  maxDate: Date
): { year: number; startDate: Date; endDate: Date } {
  const year = getAccountingDateParts(minDate).year;
  const lastYear = Math.max(year, getAccountingDateParts(maxDate).year);
  return {
    year,
    startDate: new Date(Date.UTC(year, 0, 1)),
    endDate: new Date(Date.UTC(lastYear, 11, 31)),
  };
}
