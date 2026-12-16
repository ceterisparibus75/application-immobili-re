"use server";

import { revalidatePath } from "next/cache";

import type { ActionResult } from "@/actions/society";
import { createAuditLog } from "@/lib/audit";
import { checkCollectiveAccountCode, isAuxiliaryAccountCode } from "@/lib/accounting-collective";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";

const RESULT_CLASSES = new Set(["6", "7"]);

/**
 * Le changement de classe fait-il passer le compte du résultat (classes 6 et 7)
 * hors du résultat (bilan, ou « AUX » sans collectif, exclu aussi du résultat),
 * ou l'inverse ? Comparaison sur le premier caractère de la classe.
 */
function crossesResultBoundary(previousType: string, nextType: string): boolean {
  const before = previousType.trim().charAt(0);
  const after = nextType.trim().charAt(0);
  if (before === after) return false;
  return RESULT_CLASSES.has(before) !== RESULT_CLASSES.has(after);
}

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
    const context = await requireSocietyActionContext(societyId, "COMPTABLE");

    const account = await prisma.accountingAccount.findFirst({
      where: { id: accountId, societyId },
      select: { id: true, code: true, type: true, collectiveAccountCode: true },
    });
    if (!account) return { success: false, error: "Compte introuvable" };
    if (!isAuxiliaryAccountCode(account.code)) {
      return {
        success: false,
        error: `Le compte ${account.code} tire sa classe de son numéro : seul un compte auxiliaire (code non numérique) se rattache à un compte collectif`,
      };
    }

    let nextCode: string | null = null;
    if (collectiveAccountCode && collectiveAccountCode.trim()) {
      const check = checkCollectiveAccountCode(collectiveAccountCode);
      if (!check.ok) return { success: false, error: check.error };
      nextCode = check.code;
    }
    // Collectif limité aux comptes de tiers (classe 4), comme la liste de l'écran
    // (décision du 16/12/2026, relecture A389).
    if (nextCode && !nextCode.startsWith("4")) {
      return {
        success: false,
        error: `Compte collectif ${nextCode} invalide : un compte collectif est un compte de tiers (classe 4, ex. 411000 ou 401000)`,
      };
    }
    const nextType = nextCode ? nextCode.charAt(0) : "AUX";

    // Règle « Refuser si exercice clos » (décision du 16/12/2026) : un changement
    // qui fait passer le compte du résultat (6/7) au bilan, ou l'inverse,
    // réécrirait le résultat d'un exercice clos s'il y porte des lignes.
    if (crossesResultBoundary(account.type, nextType)) {
      const closedYears = await prisma.fiscalYear.findMany({
        where: { societyId, isClosed: true },
        select: { id: true, year: true, startDate: true, endDate: true },
        orderBy: { year: "asc" },
      });
      if (closedYears.length > 0) {
        const line = await prisma.journalEntryLine.findFirst({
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
            success: false,
            error: `Ce compte a des écritures dans un exercice clos (${year ? `exercice ${year}` : "exercice clos"}) : passez une écriture de reclassement sur l'exercice ouvert`,
          };
        }
      }
    }

    const updated = await prisma.accountingAccount.update({
      where: { id: account.id },
      data: { collectiveAccountCode: nextCode, type: nextType },
      select: { id: true, code: true, type: true, collectiveAccountCode: true },
    });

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
