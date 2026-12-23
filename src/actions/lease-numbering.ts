"use server";

// Réglage du préfixe des numéros de bail d'une société (17/12/2026).
// Rôle ADMIN_SOCIETE au minimum. Les baux déjà numérotés gardent leur numéro :
// seul le préfixe des prochains baux change, le compteur de l'année continue.

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { ForbiddenError } from "@/lib/permissions";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { deriveLeasePrefix, updateLeasePrefixSchema, type UpdateLeasePrefixInput } from "@/lib/lease-prefix";

type ActionResult<T = void> = { success: boolean; data?: T; error?: string };

function actionError(error: unknown, label: string, fallback: string): ActionResult<never> {
  if (error instanceof UnauthenticatedActionError || error instanceof ForbiddenError) {
    return { success: false, error: error.message };
  }
  console.error(`[${label}]`, error);
  return { success: false, error: fallback };
}

/** Réglage actuel : préfixe enregistré, préfixe proposé (dérivé du nom) et compteur de l'année. */
export async function getLeaseNumberingSettings(societyId: string): Promise<
  ActionResult<{
    leasePrefix: string | null;
    suggestedPrefix: string | null;
    nextLeaseNumber: number | null;
    leaseNumberYear: number | null;
  }>
> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "baux", permission: "read" });
    const society = await prisma.society.findUnique({
      where: { id: societyId },
      select: { name: true, leasePrefix: true, nextLeaseNumber: true, leaseNumberYear: true },
    });
    if (!society) return { success: false, error: "Société introuvable" };
    return {
      success: true,
      data: {
        leasePrefix: society.leasePrefix,
        suggestedPrefix: deriveLeasePrefix(society.name),
        nextLeaseNumber: society.nextLeaseNumber,
        leaseNumberYear: society.leaseNumberYear,
      },
    };
  } catch (error) {
    return actionError(error, "getLeaseNumberingSettings", "Erreur lors de la lecture de la numérotation des baux");
  }
}

/** Enregistre le préfixe (validé par le même schéma que le formulaire) et l'inscrit au journal d'audit. */
export async function updateLeasePrefix(input: UpdateLeasePrefixInput): Promise<ActionResult<{ leasePrefix: string }>> {
  try {
    const parsed = updateLeasePrefixSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }
    const { societyId, leasePrefix } = parsed.data;
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "baux", permission: "write" });

    const current = await prisma.society.findUnique({
      where: { id: societyId },
      select: { leasePrefix: true },
    });
    if (!current) return { success: false, error: "Société introuvable" };
    if (current.leasePrefix === leasePrefix) return { success: true, data: { leasePrefix } };

    await prisma.society.update({ where: { id: societyId }, data: { leasePrefix } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Society",
      entityId: societyId,
      details: {
        field: "leasePrefix",
        previousLeasePrefix: current.leasePrefix,
        leasePrefix,
        note: "Les baux déjà numérotés gardent leur numéro",
      },
    });

    revalidatePath(`/societes/${societyId}`);
    revalidatePath(`/societes/${societyId}/modifier`);
    return { success: true, data: { leasePrefix } };
  } catch (error) {
    return actionError(error, "updateLeasePrefix", "Erreur lors de l'enregistrement du préfixe");
  }
}
