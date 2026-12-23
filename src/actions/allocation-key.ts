"use server";

import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { ALLOCATION_KEY_TOLERANCE } from "@/lib/charge-allocation";

export type AllocationEntry = {
  lotId: string;
  percentage: number;
};

export type SetAllocationKeyInput = {
  categoryId: string;
  entries: AllocationEntry[];
};

export type AllocationKeyData = {
  id: string | null;
  categoryId: string;
  entries: Array<{
    lotId: string;
    lotNumber: string;
    lotArea: number;
    percentage: number;
    /** Lot de l'immeuble absent de la clé enregistrée (créé depuis) : à répartir (A96). */
    isNew: boolean;
  }>;
};

export async function setAllocationKey(
  societyId: string,
  input: SetAllocationKeyInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const category = await prisma.chargeCategory.findFirst({
      where: { id: input.categoryId, societyId },
    });
    if (!category) return { success: false, error: "Categorie introuvable" };

    // A95 (17/12/2026) : la somme doit faire 100 % à 0,01 point près (la
    // tolérance de 0,5 point laissait répartir 100,4 % d'une charge). Le
    // formulaire affiche l'écart et propose « Normaliser ».
    if (input.entries.some((e) => !Number.isFinite(e.percentage) || e.percentage < 0 || e.percentage > 100)) {
      return { success: false, error: "Chaque part doit être comprise entre 0 et 100 %" };
    }
    const total = Math.round(input.entries.reduce((s, e) => s + e.percentage, 0) * 1e6) / 1e6;
    if (Math.abs(total - 100) > ALLOCATION_KEY_TOLERANCE) {
      const ecart = total - 100;
      return {
        success: false,
        error: `La somme des parts doit être égale à 100 % (actuellement ${total.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %, écart ${ecart > 0 ? "+" : ""}${ecart.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} point). Utilisez « Normaliser » pour ramener les parts à 100 %.`,
      };
    }

    // Chaque lot doit appartenir à l'immeuble de la catégorie (donc à la société).
    const lotIds = [...new Set(input.entries.map((e) => e.lotId))];
    if (lotIds.length !== input.entries.length) {
      return { success: false, error: "Un lot figure plusieurs fois dans la clé de répartition" };
    }
    const lots = await prisma.lot.findMany({
      where: { id: { in: lotIds }, buildingId: category.buildingId },
      select: { id: true },
    });
    if (lots.length !== lotIds.length) {
      return { success: false, error: "Lot introuvable dans l'immeuble de la catégorie" };
    }

    const key = await prisma.$transaction(async (tx) => {
      const existingKey = await tx.allocationKey.findFirst({
        where: { categoryId: input.categoryId },
        select: { id: true },
      });
      const upserted = existingKey
        ? await tx.allocationKey.update({
            where: { id: existingKey.id },
            data: { method: "PERSONNALISE" },
          })
        : await tx.allocationKey.create({
            data: { categoryId: input.categoryId, method: "PERSONNALISE" },
          });

      await tx.allocationKeyEntry.deleteMany({
        where: { allocationKeyId: upserted.id },
      });

      await tx.allocationKeyEntry.createMany({
        data: input.entries.map((e) => ({
          allocationKeyId: upserted.id,
          lotId: e.lotId,
          percentage: e.percentage,
        })),
      });

      return upserted;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "ChargeCategory",
      entityId: input.categoryId,
      details: {
        event: "SET_ALLOCATION_KEY",
        keyId: key.id,
        entriesCount: input.entries.length,
      },
    });

    revalidatePath("/charges");
    return { success: true, data: { id: key.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[setAllocationKey]", error);
    return { success: false, error: "Erreur lors de l'enregistrement de la cle" };
  }
}

export async function getOrCreateAllocationKey(
  societyId: string,
  categoryId: string
): Promise<ActionResult<AllocationKeyData>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "read" });

    const category = await prisma.chargeCategory.findFirst({
      where: { id: categoryId, societyId },
      select: { buildingId: true },
    });
    if (!category) return { success: false, error: "Categorie introuvable" };

    const [key, lots] = await Promise.all([
      prisma.allocationKey.findFirst({
        where: { categoryId, category: { societyId } },
        select: { id: true, entries: { select: { lotId: true, percentage: true } } },
      }),
      // A96 (17/12/2026) : TOUS les lots actuels de l'immeuble, y compris ceux
      // créés après l'enregistrement de la clé (ils apparaissent à 0 %).
      prisma.lot.findMany({
        where: { buildingId: category.buildingId },
        select: { id: true, number: true, area: true },
        orderBy: { number: "asc" },
      }),
    ]);

    const saved = new Map((key?.entries ?? []).map((e) => [e.lotId, e.percentage]));
    return {
      success: true,
      data: {
        id: key?.id ?? null,
        categoryId,
        entries: lots.map((l) => ({
          lotId: l.id,
          lotNumber: l.number,
          lotArea: l.area,
          percentage: saved.get(l.id) ?? 0,
          isNew: !!key && !saved.has(l.id),
        })),
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getOrCreateAllocationKey]", error);
    return { success: false, error: "Erreur lors de la recuperation des cles" };
  }
}

export async function deleteAllocationKey(
  societyId: string,
  categoryId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "delete" });

    const category = await prisma.chargeCategory.findFirst({
      where: { id: categoryId, societyId },
      select: { id: true },
    });
    if (!category) return { success: false, error: "Categorie introuvable" };

    await prisma.allocationKey.deleteMany({
      where: { categoryId: category.id, category: { societyId } },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "ChargeCategory",
      entityId: categoryId,
      details: { event: "DELETE_ALLOCATION_KEY" },
    });

    revalidatePath("/charges");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteAllocationKey]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}
