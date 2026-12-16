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
  roundCents,
  type FiscalYearCloseChecklist,
  type FiscalYearRow,
  type OpeningEntryLine,
} from "@/actions/accounting-shared";
import { assignFecNumbersToFiscalYear } from "@/actions/accounting-fec-numbering";
import { fiscalYearDateRange } from "@/lib/accounting-dates";
import { isZeroAmount, linesBalanceInCents } from "@/lib/money-cents";
import {
  findFiscalYearOverlapError,
  lockSocietyFiscalYears,
  validateFiscalYearBounds,
} from "@/lib/fiscal-year-period";

// ─── Exercices fiscaux ────────────────────────────────────────────────────────

export async function getFiscalYears(societyId: string): Promise<ActionResult<FiscalYearRow[]>> {
  try {
    await requireSocietyActionContext(societyId);

    const rows = await prisma.fiscalYear.findMany({
      where: { societyId },
      include: {
        closedBy: { select: { firstName: true, name: true } },
      },
      orderBy: { year: "desc" },
    });

    return { success: true, data: rows };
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
    const context = await requireSocietyActionContext(societyId, "COMPTABLE");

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

// Attribution systematique des numeros FEC (EcritureNum) a la cloture.
// Garantit l'inalterabilite CGI art. 54 : tout re-export du FEC produira
// le meme fichier. Idempotent : si deja numerote, no-op.
// On ne fait pas remonter l'erreur en cas d'echec (la cloture reste
// valide), mais on la logue : l'admin pourra relancer manuellement
// assignFecNumbersToFiscalYear plus tard.
async function assignFecNumbersAfterClose(societyId: string, fiscalYearId: string): Promise<void> {
  try {
    const numbering = await assignFecNumbersToFiscalYear(societyId, fiscalYearId);
    if (!numbering.success) {
      console.warn(
        "[closeFiscalYear] Numerotation FEC non appliquee automatiquement :",
        numbering.error
      );
    }
  } catch (error) {
    console.warn("[closeFiscalYear] Numerotation FEC a echoue :", error);
  }
}

export async function closeFiscalYear(societyId: string, fiscalYearId: string): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const checklist = await buildFiscalYearCloseChecklist(societyId, fiscalYearId);
    if (!checklist) return { success: false, error: "Exercice introuvable" };
    if (checklist.isClosed) {
      // Réparation (A104) : une clôture interrompue entre le verrouillage de
      // l'exercice et celui de ses écritures (code antérieur, deux requêtes
      // séparées) laissait des écritures modifiables. Un nouvel essai les
      // verrouille au lieu de refuser.
      const repaired = await prisma.journalEntry.updateMany({
        where: { societyId, fiscalYearId, status: { not: "CLOTUREE" } },
        data: { status: "CLOTUREE" },
      });
      if (repaired.count === 0) return { success: false, error: "Cet exercice est déjà clôturé" };
      await createAuditLog({
        societyId,
        userId: context.userId,
        action: "UPDATE",
        entity: "FiscalYear",
        entityId: fiscalYearId,
        details: { action: "close-repair", year: checklist.year, lockedEntries: repaired.count },
      });
      await assignFecNumbersAfterClose(societyId, fiscalYearId);
      revalidatePath("/comptabilite");
      return { success: true };
    }
    const blockingCheck = checklist.checks.find((check) => check.status === "BLOCKING");
    if (blockingCheck) return { success: false, error: blockingCheck.detail };

    // Clôture de l'exercice ET verrouillage de ses écritures dans une seule
    // transaction (A104) : une panne entre les deux ne laisse plus un exercice
    // clôturé aux écritures modifiables. La mise à jour conditionnelle
    // (isClosed: false) écarte une seconde clôture simultanée.
    // Verrou de l'exercice (dernier lot, 17/12/2026) : le même `FOR UPDATE` que
    // `updateAccountReview` ; les points bloquants sont recalculés sous ce verrou,
    // une révision modifiée depuis le premier contrôle ne passe donc plus.
    const outcome = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ isClosed: boolean; year: number }>>`
        SELECT "isClosed", "year" FROM "FiscalYear"
        WHERE "id" = ${fiscalYearId} AND "societyId" = ${societyId}
        FOR UPDATE`;
      const lockedYear = locked?.[0];
      if (!lockedYear) return { error: "Exercice introuvable" } as const;
      if (lockedYear.isClosed) return { error: "Cet exercice est déjà clôturé" } as const;

      const fresh = await buildFiscalYearCloseChecklist(societyId, fiscalYearId, tx);
      if (!fresh) return { error: "Exercice introuvable" } as const;
      const freshBlocking = fresh.checks.find((check) => check.status === "BLOCKING");
      if (freshBlocking) return { error: freshBlocking.detail } as const;

      const marked = await tx.fiscalYear.updateMany({
        where: { id: fiscalYearId, societyId, isClosed: false },
        data: { isClosed: true, closedAt: new Date(), closedById: context.userId },
      });
      if (marked.count === 0) return { error: "Cet exercice est déjà clôturé" } as const;
      await tx.journalEntry.updateMany({
        where: { societyId, fiscalYearId },
        data: { status: "CLOTUREE" },
      });
      return { closed: true } as const;
    }, { timeout: 30_000 });
    if ("error" in outcome) return { success: false, error: outcome.error };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "FiscalYear",
      entityId: fiscalYearId,
      details: { action: "close", year: checklist.year },
    });

    await assignFecNumbersAfterClose(societyId, fiscalYearId);

    revalidatePath("/comptabilite");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[closeFiscalYear]", error);
    return { success: false, error: "Erreur lors de la clôture" };
  }
}

export async function getFiscalYearCloseChecklist(
  societyId: string,
  fiscalYearId: string
): Promise<ActionResult<FiscalYearCloseChecklist>> {
  try {
    await requireSocietyActionContext(societyId, "COMPTABLE");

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
): Promise<ActionResult<{ id: string; alreadyExists: boolean }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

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
      select: { id: true, year: true, startDate: true, isClosed: true },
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

    const lines = await prisma.journalEntryLine.findMany({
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
        account: { select: { code: true, label: true, type: true } },
      },
    });

    const totals = new Map<string, { accountId: string; code: string; label: string; type: string; debit: number; credit: number }>();
    for (const line of lines) {
      const current = totals.get(line.accountId) ?? {
        accountId: line.accountId,
        code: line.account.code,
        label: line.account.label,
        type: line.account.type,
        debit: 0,
        credit: 0,
      };
      current.debit = roundCents(current.debit + line.debit);
      current.credit = roundCents(current.credit + line.credit);
      totals.set(line.accountId, current);
    }

    const openingLines: OpeningEntryLine[] = [];
    let products = 0;
    let charges = 0;
    for (const account of [...totals.values()].sort((a, b) => a.code.localeCompare(b.code))) {
      if (account.type === "6") {
        charges = roundCents(charges + account.debit - account.credit);
        continue;
      }
      if (account.type === "7") {
        products = roundCents(products + account.credit - account.debit);
        continue;
      }
      if (!["1", "2", "3", "4", "5"].includes(account.type)) continue;

      const balance = roundCents(account.debit - account.credit);
      // Centimes entiers, sans tolérance (A106) : un solde de 0,01 € est reporté.
      if (isZeroAmount(balance)) continue;
      openingLines.push({
        accountId: account.accountId,
        debit: balance > 0 ? balance : 0,
        credit: balance < 0 ? Math.abs(balance) : 0,
        label: `A-nouveau ${account.code} - ${account.label}`,
      });
    }

    const result = roundCents(products - charges);
    if (result > 0) {
      const resultAccount = await ensureAccountingAccount(societyId, "120000", "Résultat de l'exercice (bénéfice)", "1");
      openingLines.push({ accountId: resultAccount.id, debit: 0, credit: result, label: "Résultat bénéficiaire reporté" });
    } else if (result < 0) {
      const resultAccount = await ensureAccountingAccount(societyId, "129000", "Résultat de l'exercice (perte)", "1");
      openingLines.push({ accountId: resultAccount.id, debit: Math.abs(result), credit: 0, label: "Résultat déficitaire reporté" });
    }

    if (openingLines.length < 2 || !linesBalanceInCents(openingLines)) {
      return { success: false, error: "Impossible de générer des à-nouveaux équilibrés" };
    }

    // Verrou de ligne sur l'exercice cible, puis contrôle d'existence sous
    // verrou (A105) : deux générations simultanées créaient deux écritures
    // d'à-nouveaux identiques. La seconde attend la première et retrouve son
    // écriture.
    const generated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "FiscalYear" WHERE "id" = ${target.id} FOR UPDATE`;
      const already = await tx.journalEntry.findFirst({
        where: { societyId, reference },
        select: { id: true },
      });
      if (already) return { id: already.id, alreadyExists: true };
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
      return { id: created.id, alreadyExists: false };
    });
    if (generated.alreadyExists) return { success: true, data: generated };
    const entry = { id: generated.id };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "JournalEntry",
      entityId: entry.id,
      details: { action: "GENERATE_OPENING_ENTRIES", sourceFiscalYearId, targetFiscalYearId: target.id },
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
