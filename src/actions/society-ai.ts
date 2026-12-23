"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError, hasMinRole, requireSocietyAccess } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";

/**
 * Réglage « Intelligence artificielle » de la société (`Society.aiEnabled`,
 * décision de l'utilisateur du 20/12/2026). Lecture : tout membre ; modification :
 * ADMIN_SOCIETE. Effet appliqué par `consumeAiQuota` (src/lib/society-ai.ts).
 */
export async function getSocietyAiSetting(
  societyId: string,
): Promise<ActionResult<{ enabled: boolean; canEdit: boolean }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "dashboard", permission: "read" });
    const access = await requireSocietyAccess(context.userId, societyId, { module: "dashboard", permission: "read" });
    const society = await prisma.society.findUnique({ where: { id: societyId }, select: { aiEnabled: true } });
    if (!society) return { success: false, error: "Société introuvable" };
    return { success: true, data: { enabled: society.aiEnabled, canEdit: hasMinRole(access.role, "ADMIN_SOCIETE") } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError || error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[getSocietyAiSetting]", error);
    return { success: false, error: "Erreur lors de la lecture du réglage" };
  }
}

export async function setSocietyAiEnabled(
  societyId: string,
  enabled: boolean,
): Promise<ActionResult<{ enabled: boolean }>> {
  try {
    if (typeof enabled !== "boolean") return { success: false, error: "Valeur invalide" };
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });
    const { count } = await prisma.society.updateMany({ where: { id: societyId }, data: { aiEnabled: enabled } });
    if (count !== 1) return { success: false, error: "Société introuvable" };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Society",
      entityId: societyId,
      details: { field: "aiEnabled", value: enabled },
    });
    revalidatePath("/parametres");
    return { success: true, data: { enabled } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError || error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[setSocietyAiEnabled]", error);
    return { success: false, error: "Erreur lors de l'enregistrement" };
  }
}
