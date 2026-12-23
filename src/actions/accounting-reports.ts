"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import type { ActionResult } from "@/actions/society";
import { Prisma, type JournalType } from "@/generated/prisma/client";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  getAccountingJournalTypeAliases,
  isAccountingJournalType,
} from "@/lib/accounting-journals";
import { roundCents, type BalanceRow, type GrandLivreRow } from "@/actions/accounting-shared";
import { dateInputEndExclusive, dateInputStart } from "@/lib/accounting-dates";
import { GRAND_LIVRE_MAX_PAGE_SIZE } from "@/lib/grand-livre-export";

// Bornes de pagination pour le Grand Livre. Le plafond par appel est partagé
// avec l'export (`fetchAllGrandLivreRows`), qui parcourt toutes les pages.
const GRAND_LIVRE_DEFAULT_PAGE_SIZE = 100;

export type GrandLivrePage = {
  data: GrandLivreRow[];
  total: number;
  page: number;
  pageSize: number;
};

// ─── Balance ──────────────────────────────────────────────────────────────────

export async function getBalance(
  societyId: string,
  filters: { fiscalYearId?: string; classe?: string; dateFrom?: string; dateTo?: string }
): Promise<ActionResult<BalanceRow[]>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });

    // Agrégation SQL : GROUP BY accountId côté Postgres pour éviter de
    // ramener toutes les lignes en mémoire (OOM sur gros exercices).
    const classeClause = filters.classe
      ? Prisma.sql`AND aa.type = ${filters.classe}`
      : Prisma.empty;
    const fyClause = filters.fiscalYearId
      ? Prisma.sql`AND je."fiscalYearId" = ${filters.fiscalYearId}`
      : Prisma.empty;
    // Jours comptables entiers (Europe/Paris) : la date de fin est incluse
    // jusqu'au lendemain 00:00 exclu (A17, audit du 17/12/2026).
    const dateFrom = filters.dateFrom ? dateInputStart(filters.dateFrom) : null;
    const dateToExclusive = filters.dateTo ? dateInputEndExclusive(filters.dateTo) : null;
    const dateFromClause = dateFrom
      ? Prisma.sql`AND je."entryDate" >= ${dateFrom}`
      : Prisma.empty;
    const dateToClause = dateToExclusive
      ? Prisma.sql`AND je."entryDate" < ${dateToExclusive}`
      : Prisma.empty;

    const rows = await prisma.$queryRaw<Array<{
      accountId: string;
      code: string;
      label: string;
      classe: string;
      totalDebit: number;
      totalCredit: number;
    }>>`
      SELECT
        aa.id AS "accountId",
        aa.code AS "code",
        aa.label AS "label",
        aa.type AS "classe",
        COALESCE(SUM(jel.debit), 0)::float8 AS "totalDebit",
        COALESCE(SUM(jel.credit), 0)::float8 AS "totalCredit"
      FROM "JournalEntryLine" jel
      JOIN "AccountingAccount" aa ON jel."accountId" = aa.id
      JOIN "JournalEntry" je ON jel."journalEntryId" = je.id
      WHERE aa."societyId" = ${societyId}
      ${classeClause}
      ${fyClause}
      ${dateFromClause}
      ${dateToClause}
      GROUP BY aa.id, aa.code, aa.label, aa.type
      ORDER BY aa.code
    `;

    const data: BalanceRow[] = rows.map((row) => {
      const totalDebit = roundCents(Number(row.totalDebit));
      const totalCredit = roundCents(Number(row.totalCredit));
      const diff = totalDebit - totalCredit;
      return {
        accountId: row.accountId,
        code: row.code,
        label: row.label,
        classe: row.classe,
        totalDebit,
        totalCredit,
        soldeDebiteur: diff > 0 ? roundCents(diff) : 0,
        soldeCrediteur: diff < 0 ? roundCents(-diff) : 0,
      };
    });

    return { success: true, data };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getBalance]", error);
    return { success: false, error: "Erreur lors du calcul de la balance" };
  }
}

// ─── Grand Livre ──────────────────────────────────────────────────────────────

export async function getGrandLivre(
  societyId: string,
  filters: {
    accountId?: string;
    fiscalYearId?: string;
    journalType?: string;
    dateFrom?: string;
    dateTo?: string;
    nonLettered?: boolean;
    letteringStatus?: "all" | "lettered" | "unlettered";
    letteringCode?: string;
    page?: number;
    pageSize?: number;
  }
): Promise<ActionResult<GrandLivrePage>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });

    if (filters.journalType && !isAccountingJournalType(filters.journalType)) {
      return { success: false, error: "Journal comptable non supporté" };
    }

    const page = Math.max(1, Math.floor(filters.page ?? 1));
    const requestedSize = Math.floor(filters.pageSize ?? GRAND_LIVRE_DEFAULT_PAGE_SIZE);
    const pageSize = Math.min(
      GRAND_LIVRE_MAX_PAGE_SIZE,
      Math.max(1, requestedSize)
    );
    const skip = (page - 1) * pageSize;

    const journalTypeFilter: Prisma.JournalEntryWhereInput["journalType"] | undefined = filters.journalType
      ? isAccountingJournalType(filters.journalType)
        ? { in: getAccountingJournalTypeAliases(filters.journalType) as JournalType[] }
        : filters.journalType as JournalType
      : undefined;
    // Jours comptables entiers (Europe/Paris) : la date de fin est incluse
    // jusqu'au lendemain 00:00 exclu (A17, audit du 17/12/2026).
    const dateFrom = filters.dateFrom ? dateInputStart(filters.dateFrom) : null;
    const dateToExclusive = filters.dateTo ? dateInputEndExclusive(filters.dateTo) : null;
    const entryDateFilter: Prisma.DateTimeFilter | undefined =
      dateFrom || dateToExclusive
        ? { ...(dateFrom ? { gte: dateFrom } : {}), ...(dateToExclusive ? { lt: dateToExclusive } : {}) }
        : undefined;
    const journalEntryWhere: Prisma.JournalEntryWhereInput = {
      ...(filters.fiscalYearId ? { fiscalYearId: filters.fiscalYearId } : {}),
      ...(journalTypeFilter ? { journalType: journalTypeFilter } : {}),
      ...(entryDateFilter ? { entryDate: entryDateFilter } : {}),
    };
    const letteringCode = filters.letteringCode?.trim() || undefined;
    const letteringFilter: Prisma.JournalEntryLineWhereInput =
      letteringCode
        ? { OR: [{ letteringCode }, { lettrage: letteringCode }] }
        : filters.nonLettered || filters.letteringStatus === "unlettered"
          ? { letteringCode: null, lettrage: null }
          : filters.letteringStatus === "lettered"
            ? { OR: [{ letteringCode: { not: null } }, { lettrage: { not: null } }] }
            : {};

    const whereClause: Prisma.JournalEntryLineWhereInput = {
      ...(filters.accountId ? { accountId: filters.accountId } : {}),
      ...letteringFilter,
      account: { societyId },
      journalEntry: journalEntryWhere,
    };

    // Pagination serveur : au plus GRAND_LIVRE_MAX_PAGE_SIZE lignes par appel
    // pour ménager la mémoire. L'UI expose précédent / suivant ; les exports
    // CSV, TXT et PDF parcourent TOUTES les pages (fetchAllGrandLivreRows) et
    // échouent explicitement s'il manque une ligne (A15, audit du 17/12/2026).
    const [lines, total] = await Promise.all([
      prisma.journalEntryLine.findMany({
        where: whereClause,
        include: {
          account: { select: { code: true, label: true } },
          journalEntry: {
            select: { entryDate: true, piece: true, journalType: true, label: true, status: true },
          },
        },
        orderBy: [{ journalEntry: { entryDate: "asc" } }, { id: "asc" }],
        skip,
        take: pageSize,
      }),
      prisma.journalEntryLine.count({ where: whereClause }),
    ]);

    // Solde d'ouverture de la page, par compte : somme des mouvements filtrés
    // qui précèdent la première ligne de la page dans l'ordre (date, id),
    // calculée par agrégat côté base. Sans lui, le solde cumulé repartait de
    // zéro à chaque page (A16, audit du 17/12/2026).
    const soldesByAccount = new Map<string, number>();
    const firstLine = lines[0];
    if (skip > 0 && firstLine) {
      const firstDate = firstLine.journalEntry.entryDate;
      const accountIds = [...new Set(lines.map((line) => line.accountId))];
      const priorSums = await prisma.journalEntryLine.groupBy({
        by: ["accountId"],
        where: {
          AND: [
            whereClause,
            { accountId: { in: accountIds } },
            {
              OR: [
                { journalEntry: { entryDate: { lt: firstDate } } },
                { journalEntry: { entryDate: firstDate }, id: { lt: firstLine.id } },
              ],
            },
          ],
        },
        _sum: { debit: true, credit: true },
      });
      for (const row of priorSums ?? []) {
        soldesByAccount.set(
          row.accountId,
          roundCents((row._sum.debit ?? 0) - (row._sum.credit ?? 0))
        );
      }
    }

    // Solde cumulé par compte, à partir du solde d'ouverture de la page.
    const data: GrandLivreRow[] = lines.map((line) => {
      const previousSolde = soldesByAccount.get(line.accountId) ?? 0;
      const solde = roundCents(previousSolde + line.debit - line.credit);
      soldesByAccount.set(line.accountId, solde);
      return {
        id: line.id,
        accountId: line.accountId,
        date: line.journalEntry.entryDate,
        piece: line.journalEntry.piece,
        journalType: line.journalEntry.journalType,
        label: line.label ?? line.journalEntry.label,
        debit: line.debit,
        credit: line.credit,
        solde,
        lettrage: line.letteringCode ?? line.lettrage,
        status: line.journalEntry.status,
        accountCode: line.account.code,
        accountLabel: line.account.label,
      };
    });

    return { success: true, data: { data, total, page, pageSize } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getGrandLivre]", error);
    return { success: false, error: "Erreur lors de la récupération du grand livre" };
  }
}
