"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { assertBuildingInSociety, assertLotInSociety } from "@/lib/society-ownership";
import {
  createMaintenanceSchema,
  updateMaintenanceSchema,
  type CreateMaintenanceInput,
  type UpdateMaintenanceInput,
} from "@/validations/maintenance";
import { revalidatePath } from "next/cache";
import { partialDate } from "@/lib/partial-update";
import type { ActionResult } from "@/actions/society";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";

/** Le lot choisi (facultatif : « Tout l'immeuble ») doit appartenir à l'immeuble de l'intervention. */
async function lotBelongsToBuilding(
  lotId: string | null | undefined,
  buildingId: string
): Promise<boolean> {
  if (!lotId) return true;
  const lot = await prisma.lot.findFirst({
    where: { id: lotId, buildingId },
    select: { id: true },
  });
  return Boolean(lot);
}

const providerScope = (societyId: string) => ({
  societyId, isActive: true, contactType: "PRESTATAIRE" as const,
});

export async function maintenanceProviders(societyId: string) {
  const writer = await getOptionalSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write",
  });
  if (!writer) return [];
  const reader = await getOptionalSocietyActionContext(societyId, { module: "contacts", permission: "read" });
  if (reader?.userId !== writer.userId) return [];
  return prisma.contact.findMany({
    where: providerScope(societyId), select: { id: true, name: true, company: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
}

export async function createMaintenance(
  societyId: string,
  input: CreateMaintenanceInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = createMaintenanceSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const data = parsed.data;

    // Vérifier que l'immeuble appartient à la société
    const building = await prisma.building.findFirst({
      where: { id: data.buildingId, societyId },
    });
    if (!building) {
      return { success: false, error: "Immeuble introuvable" };
    }

    // Anti-IDOR : le lot éventuel doit appartenir à la société, et à cet immeuble.
    await assertLotInSociety(societyId, data.lotId);
    if (!(await lotBelongsToBuilding(data.lotId, data.buildingId))) {
      return { success: false, error: "Lot introuvable dans cet immeuble" };
    }

    const provider = data.contactId && { id: data.contactId, ...providerScope(societyId) };
    if (provider) {
      const reader = await getOptionalSocietyActionContext(societyId, { module: "contacts", permission: "read" });
      if (reader?.userId !== context.userId ||
          !(await prisma.contact.findFirst({ where: provider, select: { id: true } }))) {
        return { success: false, error: "Prestataire indisponible dans cette société." };
      }
    }

    const maintenance = await prisma.maintenance.create({
      data: {
        ...(provider ? {
          building: { connect: { id: data.buildingId, societyId } },
          contact: { connect: provider },
        } : { buildingId: data.buildingId }),
        lotId: data.lotId ?? null,
        title: data.title,
        description: data.description ?? null,
        scheduledAt: data.scheduledAt ? new Date(data.scheduledAt) : null,
        completedAt: data.completedAt ? new Date(data.completedAt) : null,
        cost: data.cost ?? null,
        isPaid: data.isPaid,
        notes: data.notes ?? null,
        nature: data.nature ?? "ENTRETIEN_COURANT",
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Maintenance",
      entityId: maintenance.id,
      details: { title: maintenance.title, buildingId: maintenance.buildingId },
    });

    revalidatePath(`/patrimoine/immeubles/${data.buildingId}`);

    return { success: true, data: { id: maintenance.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[createMaintenance]", error);
    return { success: false, error: "Erreur lors de la création de l'intervention" };
  }
}

export async function updateMaintenance(
  societyId: string,
  input: UpdateMaintenanceInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = updateMaintenanceSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, ...data } = parsed.data;

    const existing = await prisma.maintenance.findFirst({
      where: { id, building: { societyId } },
    });
    if (!existing) {
      return { success: false, error: "Intervention introuvable" };
    }

    // Anti-IDOR : immeuble et lot éventuellement modifiés doivent appartenir à la société.
    await assertBuildingInSociety(societyId, data.buildingId);
    await assertLotInSociety(societyId, data.lotId);
    // Lot effectif après modification (le lot conservé doit suivre un changement d'immeuble).
    const effectiveLotId = data.lotId !== undefined ? data.lotId : existing.lotId;
    if (!(await lotBelongsToBuilding(effectiveLotId, data.buildingId ?? existing.buildingId))) {
      return { success: false, error: "Lot introuvable dans cet immeuble" };
    }

    await prisma.maintenance.update({
      where: { id },
      // Mise à jour partielle : un champ absent ne change rien, seul un null
      // explicite vide la date (une modification des notes garde les dates).
      data: {
        ...data,
        scheduledAt: partialDate(data.scheduledAt),
        completedAt: partialDate(data.completedAt),
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Maintenance",
      entityId: id!,
    });

    revalidatePath(`/patrimoine/immeubles/${existing.buildingId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[updateMaintenance]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function deleteMaintenance(
  societyId: string,
  maintenanceId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "delete" });

    const existing = await prisma.maintenance.findFirst({
      where: { id: maintenanceId, building: { societyId } },
    });
    if (!existing) {
      return { success: false, error: "Intervention introuvable" };
    }

    await prisma.maintenance.delete({ where: { id: maintenanceId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Maintenance",
      entityId: maintenanceId,
    });

    revalidatePath(`/patrimoine/immeubles/${existing.buildingId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[deleteMaintenance]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}
