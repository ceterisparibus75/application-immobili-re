"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import {
  createInspectionSchema,
  updateInspectionSchema,
  type CreateInspectionInput,
  type UpdateInspectionInput,
} from "@/validations/inspection";
import { revalidatePath } from "next/cache";
import { holderAt, primaryLotIdAt } from "@/lib/inspection-lease-state";
import type { ActionResult } from "@/actions/society";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";

export async function createInspection(
  societyId: string,
  input: CreateInspectionInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

    const parsed = createInspectionSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const lease = await prisma.lease.findFirst({
      where: { id: parsed.data.leaseId, societyId },
    });
    if (!lease) return { success: false, error: "Bail introuvable" };

    const inspection = await prisma.inspection.create({
      data: {
        leaseId: parsed.data.leaseId,
        type: parsed.data.type,
        performedAt: new Date(parsed.data.performedAt),
        performedBy: parsed.data.performedBy ?? null,
        generalNotes: parsed.data.generalNotes ?? null,
        rooms: {
          create: parsed.data.rooms.map((room) => ({
            name: room.name,
            condition: room.condition,
            notes: room.notes ?? null,
          })),
        },
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Inspection",
      entityId: inspection.id,
      details: { leaseId: parsed.data.leaseId, type: parsed.data.type },
    });

    revalidatePath(`/baux/${parsed.data.leaseId}`);

    return { success: true, data: { id: inspection.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createInspection]", error);
    return { success: false, error: "Erreur lors de la création" };
  }
}

export async function updateInspection(
  societyId: string,
  input: UpdateInspectionInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

    const parsed = updateInspectionSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, ...data } = parsed.data;

    const existing = await prisma.inspection.findFirst({
      where: { id, lease: { societyId } },
    });
    if (!existing) return { success: false, error: "Inspection introuvable" };

    await prisma.inspection.update({ where: { id }, data });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Inspection",
      entityId: id,
      details: { updatedFields: Object.keys(data) },
    });

    revalidatePath(`/baux/${existing.leaseId}`);
    revalidatePath(`/baux/${existing.leaseId}/inspections/${id}`);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateInspection]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function getInspectionsByLease(societyId: string, leaseId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return [];

  return prisma.inspection.findMany({
    where: { leaseId, lease: { societyId } },
    include: {
      rooms: { orderBy: { name: "asc" } },
    },
    orderBy: { performedAt: "desc" },
  });
}

const INSPECTION_TENANT_SELECT = {
  id: true,
  entityType: true,
  companyName: true,
  firstName: true,
  lastName: true,
} as const;

const INSPECTION_LOT_SELECT = {
  id: true,
  number: true,
  building: { select: { name: true, city: true } },
} as const;

/**
 * État des lieux avec le locataire et le lot du jour de sa réalisation
 * (`tenantAtDate`, `lotAtDate`), jamais ceux du bail actuel (audit A125).
 */
export async function getInspectionById(societyId: string, inspectionId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return null;

  const inspection = await prisma.inspection.findFirst({
    where: { id: inspectionId, lease: { societyId } },
    include: {
      rooms: {
        include: { photos: true },
        orderBy: { name: "asc" },
      },
      lease: {
        select: {
          id: true,
          tenant: { select: INSPECTION_TENANT_SELECT },
          lot: { select: INSPECTION_LOT_SELECT },
        },
      },
    },
  });
  if (!inspection) return null;

  const [history, lotAmendments] = await Promise.all([
    prisma.leaseTenantHistory.findMany({
      where: { leaseId: inspection.leaseId, societyId },
      select: { startDate: true, endDate: true, tenant: { select: INSPECTION_TENANT_SELECT } },
    }),
    prisma.leaseAmendment.findMany({
      where: { leaseId: inspection.leaseId, amendmentType: "AVENANT_LOT" },
      select: { effectiveDate: true, createdAt: true, otherChanges: true },
    }),
  ]);

  const tenantAtDate = holderAt(history ?? [], inspection.performedAt, inspection.lease.tenant);
  const currentLot = inspection.lease.lot;
  const lotIdAtDate = primaryLotIdAt(currentLot.id, lotAmendments ?? [], inspection.performedAt);
  const lotAtDate =
    lotIdAtDate === currentLot.id
      ? currentLot
      : ((await prisma.lot.findFirst({
          where: { id: lotIdAtDate, building: { societyId } },
          select: INSPECTION_LOT_SELECT,
        })) ?? currentLot);

  return { ...inspection, tenantAtDate, lotAtDate };
}
