"use server";

import { prisma } from "@/lib/prisma";
import { balancedLines } from "@/lib/journal-balance";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { createFiscalYearSchema } from "@/validations/accounting";
import {
  buildFiscalYearCloseChecklist,
  ensureAccountingAccount,
  type FiscalYearCloseChecklist,
  type FiscalYearRow,
  type OpeningEntryLine,
} from "@/actions/accounting-shared";
import {
  finalizeClosedFiscalYear,
  FiscalYearFinalizationBlockedError,
  hasFinalizationWork,
  loadCloseFinalizationStatus,
  type FiscalYearFinalization,
} from "@/lib/fiscal-year-close-finalize";
import { fiscalYearDateRange, formatAccountingDate } from "@/lib/accounting-dates";
import { fromCents, linesBalanceInCents, toCents } from "@/lib/money-cents";
import {
  buildOpeningPlan,
  formatAccountsWithoutOpeningRule,
  listOpeningResidual,
  OPENING_LOSS_ACCOUNT,
  OPENING_PROFIT_ACCOUNT,
  openingEntriesCancelOut,
  type OpeningAccountBalance,
  type OpeningResidual,
} from "@/lib/accounting-opening";
import {
  findFiscalYearOverlapError,
  lockSocietyFiscalYears,
  validateFiscalYearBounds,
} from "@/lib/fiscal-year-period";

// ─── Exercices fiscaux ────────────────────────────────────────────────────────

/** Écriture déjà présente dans le journal des à-nouveaux de l'exercice cible (refus de génération). */
export type ExistingOpeningEntry = {
  id: string;
  piece: string | null;
  label: string;
  date: string;
  /** Brouillon : supprimable depuis sa page de modification. Validée ou clôturée : non supprimable. */
  draft: boolean;
  /** Brouillon : page de modification ; sinon grand livre (la page de modification ne charge que les brouillons). */
  href: string;
  /** Mention affichée pour une écriture validée. */
  note: string | null;
};

// Mention neutre (relecture R19) : la consigne porte sur les soldes par compte
// à ramener à zéro, pas sur chaque écriture — après une contre-passation
// partielle, « contre-passer chaque écriture » recréerait un solde.
const VALIDATED_OPENING_ENTRY_NOTE = "validée : non supprimable";

const EXISTING_OPENING_ENTRIES_SHOWN = 10;

export async function getFiscalYears(societyId: string): Promise<ActionResult<FiscalYearRow[]>> {
  try {
    await requireSocietyActionContext(societyId, { module: "comptabilite", permission: "read" });

    const rows = await prisma.fiscalYear.findMany({
      where: { societyId },
      include: {
        closedBy: { select: { firstName: true, name: true } },
      },
      orderBy: { year: "desc" },
    });

    // Clôture à reprendre (A296) : exercice clos dont des écritures ne sont pas
    // verrouillées, pas numérotées ou pas figées. Lecture seule ; une erreur de
    // lecture n'empêche pas l'affichage de la liste.
    const withStatus: FiscalYearRow[] = await Promise.all(
      rows.map(async (row) => {
        if (!row.isClosed) return { ...row, closeFinalization: null };
        try {
          const status = await loadCloseFinalizationStatus(prisma, societyId, row);
          return { ...row, closeFinalization: status };
        } catch (error) {
          console.error("[getFiscalYears] état de clôture", error);
          return { ...row, closeFinalization: null };
        }
      })
    );

    return { success: true, data: withStatus };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getFiscalYears]", error);
    return { success: false, error: "Erreur lors de la récupération des exercices" };
  }
}

export async function createFiscalYear(
  societyId: string,
  input: { year: number; startDate: string; endDate: string }
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    const parsed = createFiscalYearSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const period = {
      startDate: new Date(parsed.data.startDate),
      endDate: new Date(parsed.data.endDate),
    };
    // Bornes en jours civils de Paris : début ≤ fin, 24 mois au plus (A121).
    const boundsError = validateFiscalYearBounds(period);
    if (boundsError) return { success: false, error: boundsError };

    // Unicité de l'année et absence de chevauchement contrôlées sous verrou de
    // la société : deux créations simultanées ne peuvent pas se chevaucher.
    const outcome = await prisma.$transaction(async (tx) => {
      await lockSocietyFiscalYears(tx, societyId);
      const existing = await tx.fiscalYear.findUnique({
        where: { societyId_year: { societyId, year: parsed.data.year } },
        select: { id: true },
      });
      if (existing) return { error: `L'exercice ${parsed.data.year} existe déjà` } as const;
      const overlapError = await findFiscalYearOverlapError(tx, societyId, period);
      if (overlapError) return { error: overlapError } as const;
      const created = await tx.fiscalYear.create({
        data: { societyId, year: parsed.data.year, ...period },
        select: { id: true },
      });
      return { fiscalYear: created } as const;
    });
    if ("error" in outcome) return { success: false, error: outcome.error };
    const { fiscalYear } = outcome;

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "FiscalYear",
      entityId: fiscalYear.id,
      details: { year: parsed.data.year },
    });

    revalidatePath("/comptabilite");
    return { success: true, data: { id: fiscalYear.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createFiscalYear]", error);
    return { success: false, error: "Erreur lors de la création de l'exercice" };
  }
}

/**
 * Clôture d'un exercice (audit externe du 16/12/2026, A294, A296, A297).
 *
 * Une seule transaction sous le verrou de l'exercice (`FOR UPDATE`, le même que
 * `updateAccountReview`) : points bloquants recalculés sous le verrou (dont
 * l'équilibre de CHAQUE écriture, A294), exercice marqué clôturé, écritures
 * verrouillées (`CLOTUREE`), numéros FEC attribués et lignes FEC figées
 * (`finalizeClosedFiscalYear`). Une panne à n'importe quelle étape annule tout :
 * plus d'exercice clos avec un FEC provisoire (A296).
 *
 * Exercice déjà clôturé : la clôture est reprise (`resumeFiscalYearClose`) si
 * des écritures ne sont pas verrouillées, pas numérotées ou pas figées
 * (exercice clos par l'ancien code) ; sinon « Cet exercice est déjà clôturé ».
 */
export async function closeFiscalYear(societyId: string, fiscalYearId: string): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "comptabilite", permission: "write" });

    const checklist = await buildFiscalYearCloseChecklist(societyId, fiscalYearId);
    if (!checklist) return { success: false, error: "Exercice introuvable" };
    if (checklist.isClosed) return withoutData(await resumeClose(societyId, fiscalYearId, context.userId));
    const blockingCheck = checklist.checks.find((check) => check.status === "BLOCKING");
    if (blockingCheck) return { success: false, error: blockingCheck.detail };

    const outcome = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ isClosed: boolean; year: number }>>`
        SELECT "isClosed", "year" FROM "FiscalYear"
        WHERE "id" = ${fiscalYearId} AND "societyId" = ${societyId}
        FOR UPDATE`;
      const lockedYear = locked?.[0];
      if (!lockedYear) return { error: "Exercice introuvable" } as const;
      if (lockedYear.isClosed) return { alreadyClosed: true } as const;

      const fresh = await buildFiscalYearCloseChecklist(societyId, fiscalYearId, tx);
      if (!fresh) return { error: "Exercice introuvable" } as const;
      const freshBlocking = fresh.checks.find((check) => check.status === "BLOCKING");
      if (freshBlocking) return { error: freshBlocking.detail } as const;

      const marked = await tx.fiscalYear.updateMany({
        where: { id: fiscalYearId, societyId, isClosed: false },
        data: { isClosed: true, closedAt: new Date(), closedById: context.userId },
      });
      if (marked.count === 0) return { alreadyClosed: true } as const;
      const finalization = await finalizeClosedFiscalYear(tx, societyId, fiscalYearId);
      return { closed: true, finalization } as const;
    }, CLOSE_TRANSACTION_OPTIONS);
    if ("error" in outcome) return { success: false, error: outcome.error };
    if ("alreadyClosed" in outcome) return withoutData(await resumeClose(societyId, fiscalYearId, context.userId));

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "FiscalYear",
      entityId: fiscalYearId,
      details: { action: "close", year: checklist.year, ...outcome.finalization },
    });

    revalidatePath("/comptabilite");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof FiscalYearFinalizationBlockedError) return { success: false, error: error.message };
    console.error("[closeFiscalYear]", error);
    return {
      success: false,
      error: "La clôture a échoué et a été annulée : l'exercice reste ouvert et rien n'a été modifié. Réessayez.",
    };
  }
}

function withoutData(result: { success: true } | { success: false; error: string }): ActionResult {
  return result.success ? { success: true } : { success: false, error: result.error };
}

/** Délais de la transaction de clôture (verrou + contrôles + numérotation + figement). */
const CLOSE_TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 60_000 } as const;

/**
 * Reprise d'une clôture incomplète (A296) : exercice déjà clôturé dont des
 * écritures ne sont pas verrouillées, pas numérotées ou pas figées. Idempotente
 * (ne renumérote ni ne réécrit rien de déjà fait). Bouton « Reprendre la
 * clôture » de la page Exercices et clôture.
 */
export async function resumeFiscalYearClose(
  societyId: string,
  fiscalYearId: string
): Promise<ActionResult<FiscalYearFinalization>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "comptabilite", permission: "write" });
    const result = await resumeClose(societyId, fiscalYearId, context.userId);
    if (!result.success) return result;
    return { success: true, data: result.data };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof FiscalYearFinalizationBlockedError) return { success: false, error: error.message };
    console.error("[resumeFiscalYearClose]", error);
    return {
      success: false,
      error: "La reprise de la clôture a échoué et a été annulée : rien n'a été modifié. Réessayez.",
    };
  }
}

async function resumeClose(
  societyId: string,
  fiscalYearId: string,
  userId: string
): Promise<{ success: true; data: FiscalYearFinalization } | { success: false; error: string }> {
  type ResumeOutcome = { error: string } | { year: number; finalization: FiscalYearFinalization };
  const outcome = await prisma.$transaction(async (tx): Promise<ResumeOutcome> => {
    const locked = await tx.$queryRaw<Array<{ isClosed: boolean; year: number }>>`
      SELECT "isClosed", "year" FROM "FiscalYear"
      WHERE "id" = ${fiscalYearId} AND "societyId" = ${societyId}
      FOR UPDATE`;
    const lockedYear = locked?.[0];
    if (!lockedYear) return { error: "Exercice introuvable" };
    if (!lockedYear.isClosed) {
      return { error: "Cet exercice n'est pas clôturé : utilisez « Clôturer »." };
    }
    const finalization = await finalizeClosedFiscalYear(tx, societyId, fiscalYearId);
    return { year: lockedYear.year, finalization };
  }, CLOSE_TRANSACTION_OPTIONS);
  if ("error" in outcome) return { success: false, error: outcome.error };
  if (!hasFinalizationWork(outcome.finalization)) {
    return { success: false, error: "Cet exercice est déjà clôturé" };
  }
  await createAuditLog({
    societyId,
    userId,
    action: "UPDATE",
    entity: "FiscalYear",
    entityId: fiscalYearId,
    details: { action: "close-resume", year: outcome.year, ...outcome.finalization },
  });
  revalidatePath("/comptabilite");
  return { success: true, data: outcome.finalization };
}

export async function getFiscalYearCloseChecklist(
  societyId: string,
  fiscalYearId: string
): Promise<ActionResult<FiscalYearCloseChecklist>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "read" });

    const checklist = await buildFiscalYearCloseChecklist(societyId, fiscalYearId);
    if (!checklist) return { success: false, error: "Exercice introuvable" };

    return { success: true, data: checklist };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getFiscalYearCloseChecklist]", error);
    return { success: false, error: "Erreur lors du contrôle de clôture" };
  }
}

export async function generateOpeningEntries(
  societyId: string,
  sourceFiscalYearId: string
): Promise<ActionResult<{ id: string; alreadyExists: boolean }> & { existingOpeningEntries?: ExistingOpeningEntry[] }> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "comptabilite", permission: "write" });

    const source = await prisma.fiscalYear.findFirst({
      where: { id: sourceFiscalYearId, societyId },
      select: { id: true, year: true, startDate: true, endDate: true, isClosed: true },
    });
    if (!source) return { success: false, error: "Exercice source introuvable" };
    if (!source.isClosed) {
      return { success: false, error: "Les à-nouveaux ne peuvent être générés qu'après clôture de l'exercice source" };
    }

    const target = await prisma.fiscalYear.findUnique({
      where: { societyId_year: { societyId, year: source.year + 1 } },
      select: { id: true, year: true, startDate: true, endDate: true, isClosed: true },
    });
    if (!target) {
      return { success: false, error: `Créez d'abord l'exercice ${source.year + 1} pour générer les à-nouveaux` };
    }
    if (target.isClosed) {
      return { success: false, error: `Impossible de générer les à-nouveaux dans l'exercice ${target.year} déjà clôturé` };
    }

    const reference = `opening:${source.id}:${target.id}`;
    // Lecture rapide hors verrou : évite le calcul si les à-nouveaux existent.
    // Le contrôle qui fait foi est refait sous verrou plus bas (A105).
    const existing = await prisma.journalEntry.findFirst({
      where: { societyId, reference },
      select: { id: true },
    });
    if (existing) return { success: true, data: { id: existing.id, alreadyExists: true } };

    // Tout se passe dans UNE transaction (relecture A560) : soldes et
    // isClosed de l'exercice source lus sous verrou, contrôle d'existence sous
    // le verrou de l'exercice cible (A105). Ordre des verrous, identique pour
    // toutes les générations :
    // 1. société FOR KEY SHARE. Créer l'écriture prend de toute façon ce
    //    verrou (clé étrangère vers Society) ; le prendre EN PREMIER évite
    //    d'attendre la société en tenant déjà l'exercice cible. FOR KEY SHARE
    //    n'est bloqué que par FOR UPDATE (ou une modification de clé) : il est
    //    compatible avec le FOR NO KEY UPDATE de la liquidation de TVA et du
    //    reclassement, qui ne bloquent donc plus la génération.
    // 2. exercices dans l'ordre de leur date de début : source FOR SHARE,
    //    puis cible FOR UPDATE.
    const generated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Society" WHERE "id" = ${societyId} FOR KEY SHARE`;
      const lockedSource = await tx.$queryRaw<Array<{ isClosed: boolean }>>`
        SELECT "isClosed" FROM "FiscalYear" WHERE "id" = ${source.id} FOR SHARE`;
      if (lockedSource?.[0]?.isClosed === false) return { sourceOpen: true as const };
      // isClosed relu sous ce verrou (relecture R3) : un exercice cible clôturé
      // entre la lecture initiale et la transaction ne reçoit pas d'à-nouveaux.
      const lockedTarget = await tx.$queryRaw<Array<{ isClosed: boolean }>>`
        SELECT "isClosed" FROM "FiscalYear" WHERE "id" = ${target.id} FOR UPDATE`;
      if (lockedTarget?.[0]?.isClosed === true) return { closed: true as const };
      const already = await tx.journalEntry.findFirst({
        where: { societyId, reference },
        select: { id: true },
      });
      if (already) return { id: already.id, alreadyExists: true };
      // Toute autre écriture déjà présente dans le journal d'à-nouveaux de
      // l'exercice cible, quelle que soit son origine (A562 : une pièce AN
      // importée sans référence interne était doublée, 7 500 € devenant
      // 15 000 €). Rattachée à l'exercice, ou datée dans ses bornes (écriture
      // sans exercice rattaché). L'import d'écritures prend l'exercice FOR
      // SHARE : il attend ce verrou FOR UPDATE, la recherche ne manque donc
      // pas une pièce en cours d'import.
      // Décision du 17/12/2026, « Refuser la génération » : toutes les
      // écritures trouvées sont listées (nombre, dates, libellés, lien).
      // Décision du 17/12/2026, « Accepter si annulées » (relecture R17) :
      // génération acceptée si ces écritures ne comptent aucun brouillon et
      // s'annulent compte par compte au centime (contre-passées dans le
      // journal AN). Une contre-passation passée dans un autre journal ne
      // compte pas : seul le journal AN est lu. Contrôle sous les mêmes
      // verrous (exercice cible FOR UPDATE).
      // Requêtes successives : jamais de Promise.all sur le client d'une
      // transaction interactive (une seule connexion, relecture R15).
      const foreignSelect = { id: true, piece: true, label: true, entryDate: true, status: true } as const;
      const attached = await tx.journalEntry.findMany({
        where: { societyId, journalType: "AN", fiscalYearId: target.id },
        select: foreignSelect,
        orderBy: [{ entryDate: "asc" }, { id: "asc" }],
        take: EXISTING_OPENING_ENTRIES_SHOWN + 1,
      });
      const undated = await tx.journalEntry.findMany({
        where: { societyId, journalType: "AN", fiscalYearId: null, entryDate: fiscalYearDateRange(target) },
        select: foreignSelect,
        orderBy: [{ entryDate: "asc" }, { id: "asc" }],
        take: EXISTING_OPENING_ENTRIES_SHOWN + 1,
      });
      const foreignEntries = [...(attached ?? []), ...(undated ?? [])].sort(
        (x, y) => x.entryDate.getTime() - y.entryDate.getTime() || x.id.localeCompare(y.id)
      );
      let neutralizedOpeningEntries = 0;
      if (foreignEntries.length > 0) {
        const openingWhere = {
          societyId,
          journalType: "AN" as const,
          OR: [{ fiscalYearId: target.id }, { fiscalYearId: null, entryDate: fiscalYearDateRange(target) }],
        };
        const total = Math.max(
          (await tx.journalEntry.count({ where: openingWhere })) ?? foreignEntries.length,
          foreignEntries.length
        );
        const draftCount =
          (await tx.journalEntry.count({ where: { ...openingWhere, status: "BROUILLON" } })) ??
          foreignEntries.filter((entry) => entry.status === "BROUILLON").length;
        // Solde net par compte des écritures NON brouillon (les brouillons
        // sont à supprimer), additionné en centimes ligne par ligne comme le
        // plan des à-nouveaux et les états annuels (relecture R19 : une somme
        // en euros arrondie ensuite acceptait 0,005 + 0,005 contre 0,01).
        const existingLines = await tx.journalEntryLine.findMany({
          where: { journalEntry: { ...openingWhere, status: { not: "BROUILLON" } } },
          select: { accountId: true, debit: true, credit: true, account: { select: { code: true, label: true } } },
        });
        const net = new Map<string, OpeningResidual>();
        for (const row of existingLines ?? []) {
          const current = net.get(row.accountId) ?? {
            code: row.account?.code ?? "?",
            label: row.account?.label ?? "compte inconnu",
            cents: 0,
          };
          current.cents += toCents(row.debit) - toCents(row.credit);
          net.set(row.accountId, current);
        }
        const residual = [...net.values()]
          .filter((account) => account.cents !== 0)
          .sort((x, y) => x.code.localeCompare(y.code));
        if (draftCount > 0 || !openingEntriesCancelOut(residual)) {
          return {
            foreign: {
              total,
              draftCount,
              residual,
              entries: foreignEntries.slice(0, EXISTING_OPENING_ENTRIES_SHOWN),
            },
          };
        }
        neutralizedOpeningEntries = total;
      }

      const lines = await tx.journalEntryLine.findMany({
        where: {
          account: { societyId },
          journalEntry: {
            entryDate: fiscalYearDateRange(source),
          },
        },
        select: {
          debit: true,
          credit: true,
          accountId: true,
          account: { select: { code: true, label: true, type: true, accountType: true, collectiveAccountCode: true } },
        },
      });

      const totals = new Map<string, OpeningAccountBalance>();
      for (const line of lines) {
        const current = totals.get(line.accountId) ?? {
          accountId: line.accountId,
          code: line.account.code,
          label: line.account.label,
          type: line.account.type,
          accountType: line.account.accountType ?? null,
          collectiveAccountCode: line.account.collectiveAccountCode ?? null,
          balanceCents: 0,
        };
        current.balanceCents += toCents(line.debit) - toCents(line.credit);
        totals.set(line.accountId, current);
      }

      // Critère unique de classe, celui du bilan de gestion (`openingRule`,
      // src/lib/accounting-opening.ts, audit A561) : 706100 de classe stockée
      // « 4 » est un produit, porté au résultat, jamais reporté.
      const plan = buildOpeningPlan(totals.values());
      // Comptes non soldés sans règle de report (A560 : LOC001 / FOU001 sans
      // collectif disparaissaient en silence, le bilan restant équilibré) :
      // génération refusée avec la liste des comptes à rattacher.
      if (plan.withoutRule.length > 0) {
        return { refused: formatAccountsWithoutOpeningRule(plan.withoutRule, source.year) };
      }

      const openingLines: OpeningEntryLine[] = plan.carried.map((account) => ({
        accountId: account.accountId,
        debit: account.balanceCents > 0 ? fromCents(account.balanceCents) : 0,
        credit: account.balanceCents < 0 ? fromCents(-account.balanceCents) : 0,
        label: `A-nouveau ${account.code} - ${account.label}`,
      }));

      if (plan.resultCents !== 0) {
        const resultDef = plan.resultCents > 0 ? OPENING_PROFIT_ACCOUNT : OPENING_LOSS_ACCOUNT;
        const resultAccount = await tx.accountingAccount.upsert({
          where: { societyId_code: { societyId, code: resultDef.code } },
          update: { isActive: true },
          create: { societyId, code: resultDef.code, label: resultDef.label, type: "1", isActive: true },
          select: { id: true },
        });
        openingLines.push(
          plan.resultCents > 0
            ? { accountId: resultAccount.id, debit: 0, credit: fromCents(plan.resultCents), label: "Résultat bénéficiaire reporté" }
            : { accountId: resultAccount.id, debit: fromCents(-plan.resultCents), credit: 0, label: "Résultat déficitaire reporté" }
        );
      }

      if (openingLines.length < 2 || !linesBalanceInCents(openingLines)) {
        return { refused: "Impossible de générer des à-nouveaux équilibrés" };
      }

      const created = await tx.journalEntry.create({
        data: {
          societyId,
          fiscalYearId: target.id,
          journalType: "AN",
          entryDate: target.startDate,
          piece: `AN-${target.year}`,
          label: `À-nouveaux ${target.year}`,
          reference,
          status: "BROUILLON",
          lines: { create: balancedLines(openingLines) },
        },
        select: { id: true },
      });
      return { id: created.id, alreadyExists: false, neutralizedOpeningEntries };
    });
    if ("sourceOpen" in generated) {
      return { success: false, error: "Les à-nouveaux ne peuvent être générés qu'après clôture de l'exercice source" };
    }
    if ("refused" in generated && generated.refused) return { success: false, error: generated.refused };
    if ("closed" in generated) {
      return { success: false, error: `L'exercice ${target.year} est clôturé : ses à-nouveaux ne peuvent plus être générés.` };
    }
    if ("foreign" in generated && generated.foreign) {
      const { total, draftCount, residual, entries } = generated.foreign;
      const existingOpeningEntries: ExistingOpeningEntry[] = entries.map((entry) => {
        const draft = entry.status === "BROUILLON";
        return {
          id: entry.id,
          piece: entry.piece,
          label: entry.label,
          date: formatAccountingDate(entry.entryDate),
          draft,
          href: draft ? `/comptabilite/ecritures/${entry.id}/modifier` : "/comptabilite/grand-livre",
          note: draft ? null : VALIDATED_OPENING_ENTRY_NOTE,
        };
      });
      const list = existingOpeningEntries
        .map((entry) => `${entry.date} « ${entry.piece ? `${entry.piece} — ` : ""}${entry.label} »${entry.note ? ` (${entry.note})` : ""}`)
        .join(" ; ");
      const more = total > entries.length ? ` ; et ${total - entries.length} autre(s)` : "";
      const steps = [
        draftCount === 1
          ? "supprimez le brouillon (bouton « Supprimer »)"
          : draftCount > 1
            ? `supprimez les ${draftCount} brouillons (bouton « Supprimer »)`
            : null,
        residual.length > 0
          ? `ramenez à zéro, dans le journal « À nouveaux » de l'exercice ${target.year}, le solde de chacun de ces comptes ` +
            `(écritures validées, solde restant : ${listOpeningResidual(residual)}), par une écriture qui reprend ces soldes ` +
            `en sens inverse, avec l'expert-comptable`
          : null,
      ].filter(Boolean);
      return {
        success: false,
        error:
          `Le journal des à-nouveaux de l'exercice ${target.year} contient déjà ${total} écriture(s), saisie(s) ou importée(s) : ` +
          `${list}${more}. Les à-nouveaux ne sont pas générés, pour ne pas reprendre les soldes deux fois. ` +
          `Pour les régénérer : ${steps.join(" ; puis ")} ; puis relancez la génération : elle est acceptée dès que ce journal ` +
          `ne contient plus de brouillon et que le solde de chaque compte y est nul. ` +
          `Une écriture passée dans un autre journal (opérations diverses par exemple) ne compte pas. ` +
          `Pour garder la reprise existante, ne faites rien : les états annuels comparent ces écritures aux soldes de clôture ${target.year - 1}.`,
        existingOpeningEntries,
      };
    }
    if (!("id" in generated) || typeof generated.id !== "string") {
      return { success: false, error: "Erreur lors de la génération des à-nouveaux" };
    }
    if (generated.alreadyExists) return { success: true, data: { id: generated.id, alreadyExists: true } };
    const entry = { id: generated.id };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "JournalEntry",
      entityId: entry.id,
      details: {
        action: "GENERATE_OPENING_ENTRIES",
        sourceFiscalYearId,
        targetFiscalYearId: target.id,
        ...("neutralizedOpeningEntries" in generated && generated.neutralizedOpeningEntries
          ? { neutralizedOpeningEntries: generated.neutralizedOpeningEntries }
          : {}),
      },
    });

    revalidatePath("/comptabilite");
    revalidatePath("/comptabilite/cloture");
    return { success: true, data: { id: entry.id, alreadyExists: false } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[generateOpeningEntries]", error);
    return { success: false, error: "Erreur lors de la génération des à-nouveaux" };
  }
}
