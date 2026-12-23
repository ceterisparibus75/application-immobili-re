"use server";

import { revalidatePath } from "next/cache";

import type { ActionResult } from "@/actions/society";
import { createAuditLog } from "@/lib/audit";
import { checkTiersCollectiveAccountCode, crossesResultBoundary, isAuxiliaryAccountCode } from "@/lib/accounting-collective";
import { lockSocietyFiscalYearsForWrite } from "@/lib/accounting-period";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";

type Refusal = { refused: string };

/**
 * Fixe, corrige ou retire le compte collectif d'un compte auxiliaire déjà
 * présent dans le plan (décision du 16/12/2026, audit A390). Seule la fiche du
 * compte change (collectif et classe) : aucune écriture n'est créée ni
 * modifiée. Un collectif vide ou null retire le rattachement (classe « AUX »).
 */
export async function setAccountCollective(
  societyId: string,
  accountId: string,
  collectiveAccountCode: string | null
): Promise<ActionResult<{ id: string; code: string; type: string; collectiveAccountCode: string | null }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "comptabilite", permission: "write" });

    let nextCode: string | null = null;
    if (collectiveAccountCode && collectiveAccountCode.trim()) {
      // Collectif limité aux comptes de tiers (classe 4), comme la liste de
      // l'écran et l'import (décision du 16/12/2026, relecture A389).
      const check = checkTiersCollectiveAccountCode(collectiveAccountCode);
      if (!check.ok) return { success: false, error: check.error };
      nextCode = check.code;
    }
    const nextType = nextCode ? nextCode.charAt(0) : "AUX";

    // Contrôle et mise à jour dans une transaction (relecture A389) : 1) tous
    // les exercices de la société FOR SHARE (triés ; la clôture prend
    // l'exercice FOR UPDATE : une clôture en cours fait attendre, puis
    // l'exercice est relu clos), 2) le compte FOR UPDATE, relu.
    const outcome = await prisma.$transaction(async (tx) => {
      await lockSocietyFiscalYearsForWrite(tx, societyId);
      await tx.$queryRaw`
        SELECT "id" FROM "AccountingAccount" WHERE "id" = ${accountId} AND "societyId" = ${societyId} FOR UPDATE`;
      const account = await tx.accountingAccount.findFirst({
        where: { id: accountId, societyId },
        select: { id: true, code: true, type: true, accountType: true, collectiveAccountCode: true },
      });
      if (!account) return { refused: "Compte introuvable" } satisfies Refusal;
      if (!isAuxiliaryAccountCode(account.code)) {
        return {
          refused: `Le compte ${account.code} tire sa classe de son numéro : seul un compte auxiliaire (code non numérique) se rattache à un compte collectif`,
        } satisfies Refusal;
      }

      // Règle « Refuser si exercice clos » (décision du 16/12/2026) : un
      // changement qui fait passer le compte du résultat (6/7) au bilan, ou
      // l'inverse, selon le critère unique de classe du bilan de gestion et
      // des à-nouveaux (`crossesResultBoundary`, audit A561), réécrirait le
      // résultat d'un exercice clos s'il y porte des lignes.
      const after = { code: account.code, type: nextType, accountType: account.accountType, collectiveAccountCode: nextCode };
      if (crossesResultBoundary(account, after)) {
        const closedYears = (await tx.fiscalYear.findMany({
          where: { societyId, isClosed: true },
          select: { id: true, year: true, startDate: true, endDate: true },
          orderBy: { year: "asc" },
        })) ?? [];
        if (closedYears.length > 0) {
          const line = await tx.journalEntryLine.findFirst({
            where: {
              accountId: account.id,
              journalEntry: {
                societyId,
                OR: [
                  { fiscalYearId: { in: closedYears.map((fy) => fy.id) } },
                  // Écriture sans exercice rattaché, datée dans un exercice clos.
                  ...closedYears.map((fy) => ({
                    fiscalYearId: null,
                    entryDate: { gte: fy.startDate, lte: fy.endDate },
                  })),
                ],
              },
            },
            select: { journalEntry: { select: { entryDate: true, fiscalYearId: true } } },
          });
          if (line) {
            const entry = line.journalEntry;
            const year =
              closedYears.find((fy) => fy.id === entry.fiscalYearId)?.year ??
              closedYears.find((fy) => entry.entryDate >= fy.startDate && entry.entryDate <= fy.endDate)?.year;
            return {
              refused: `Ce compte a des écritures dans un exercice clos (${year ? `exercice ${year}` : "exercice clos"}) : passez une écriture de reclassement sur l'exercice ouvert`,
            } satisfies Refusal;
          }
        }
      }

      const updated = await tx.accountingAccount.update({
        where: { id: account.id },
        data: { collectiveAccountCode: nextCode, type: nextType },
        select: { id: true, code: true, type: true, collectiveAccountCode: true },
      });
      return { account, updated };
    });
    if ("refused" in outcome) return { success: false, error: outcome.refused };
    const { account, updated } = outcome;

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "AccountingAccount",
      entityId: account.id,
      details: {
        action: "COMPTE_COLLECTIF",
        code: account.code,
        before: { collectiveAccountCode: account.collectiveAccountCode, type: account.type },
        after: { collectiveAccountCode: nextCode, type: nextType },
      },
    });

    revalidatePath("/comptabilite");
    return { success: true, data: updated };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[setAccountCollective]", error);
    return { success: false, error: "Erreur lors de l'enregistrement du compte collectif" };
  }
}
