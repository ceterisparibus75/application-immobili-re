"use server";

import { revalidatePath } from "next/cache";

import type { ActionResult } from "@/actions/society";
import { createAuditLog } from "@/lib/audit";
import { checkCollectiveAccountCode, isAuxiliaryAccountCode } from "@/lib/accounting-collective";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";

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
    const nextType = nextCode ? nextCode.charAt(0) : "AUX";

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
