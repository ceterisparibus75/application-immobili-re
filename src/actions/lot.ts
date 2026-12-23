"use server";

import { assertNoBillingChangeForSociety, BillingChangeInProgressError } from "@/lib/society-subscription";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { checkSubscriptionActive, checkLotLimit, lotEndOfPeriodWarning } from "@/lib/plan-limits";
import { createAuditLog } from "@/lib/audit";
import { assertBuildingInSociety } from "@/lib/society-ownership";
import {
  createLotSchema,
  updateLotSchema,
  type CreateLotInput,
  type UpdateLotInput,
} from "@/validations/lot";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { fetchListPage } from "@/lib/list-query";
import { buildLotListOrderBy, buildLotListWhere, type LotListQuery } from "@/lib/lists/lot-list";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { cleanLotNumber, findLotWithSameNumber } from "@/lib/lot-number";

function lotNumberTakenMessage(number: string, existingNumber: string): string {
  return existingNumber === number
    ? `Le numéro de lot "${number}" existe déjà dans cet immeuble`
    : `Le numéro de lot "${number}" existe déjà dans cet immeuble sous la forme "${existingNumber}" (casse et espaces ignorés)`;
}

export async function createLot(
  societyId: string,
  input: CreateLotInput,
  options?: {
    acceptEndOfPeriodWarning?: boolean;
    /**
     * Série de créations (immeuble et lots lus par l'IA) : nombre de lots que la série
     * ajoutera encore, celui-ci compris. Il ne change PAS le moment de la question (elle
     * tombe au lot qui franchit le plafond de l'état final, décision « Question au
     * dépassement » du 17/12/2026 ; les lots déjà créés sont gardés) : il sert au total
     * annoncé, recalculé à ce moment-là (« en comptera 60 »). Borné à 1..500.
     */
    seriesRemaining?: number;
  }
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    // Vérifier abonnement actif et limite de lots
    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };
    const lotCheck = await checkLotLimit(societyId);
    if (!lotCheck.allowed) return { success: false, error: lotCheck.message };
    // Au-delà de la formule de l'état final (« Additionner, prévenir ») : accord requis.
    const seriesAdding = Math.min(500, Math.max(1, Math.trunc(Number(options?.seriesRemaining) || 1)));
    const endWarning = options?.acceptEndOfPeriodWarning ? null : await lotEndOfPeriodWarning(societyId, 1, seriesAdding);
    if (endWarning) return { success: false, error: endWarning, confirmationRequired: endWarning };

    const parsed = createLotSchema.safeParse(input);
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

    // Unicité du numéro dans l'immeuble, casse et espaces ignorés (A240).
    const number = cleanLotNumber(data.number);
    const existing = await findLotWithSameNumber(data.buildingId, number);
    if (existing) {
      return { success: false, error: lotNumberTakenMessage(number, existing.number) };
    }

    // Changement d'abonnement en cours (relecture R14, point 7) : refus immédiat. La
    // création d'un lot seul ne prend aucun verrou (contrôle de plafond existant).
    await assertNoBillingChangeForSociety(prisma, societyId);

    const lot = await prisma.lot.create({
      data: {
        buildingId: data.buildingId,
        number,
        lotType: data.lotType,
        area: data.area,
        commonShares: data.commonShares ?? 0,
        floor: data.floor ?? null,
        position: data.position ?? null,
        description: data.description ?? null,
        status: data.status,
        fiscalRegime: data.fiscalRegime || null,
        marketRentValue: data.marketRentValue ?? null,
        currentRent: data.currentRent ?? null,
        dpeClass: data.dpeClass ?? null,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Lot",
      entityId: lot.id,
      details: { number: lot.number, buildingId: lot.buildingId },
    });

    revalidatePath(`/patrimoine/immeubles/${data.buildingId}`);
    revalidatePath("/patrimoine/lots");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { id: lot.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    if (error instanceof BillingChangeInProgressError) {
      return { success: false, error: error.message };
    }
    console.error("[createLot]", error);
    return { success: false, error: "Erreur lors de la création du lot" };
  }
}

export async function updateLot(
  societyId: string,
  input: UpdateLotInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = updateLotSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, ...data } = parsed.data;

    // Vérifier que le lot appartient à la société
    const lot = await prisma.lot.findFirst({
      where: { id, building: { societyId } },
    });
    if (!lot) {
      return { success: false, error: "Lot introuvable" };
    }

    // Anti-IDOR : un lot ne peut être déplacé que vers un immeuble de la même société.
    await assertBuildingInSociety(societyId, data.buildingId);

    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      updateData[key] = value === "" ? null : value;
    }

    // Numéro ou immeuble changé : unicité dans l'immeuble d'arrivée, casse et espaces ignorés (A240).
    if (typeof data.number === "string" || data.buildingId) {
      const number = typeof data.number === "string" ? cleanLotNumber(data.number) : lot.number;
      if (typeof data.number === "string") updateData.number = number;
      const targetBuildingId = data.buildingId || lot.buildingId;
      const existing = await findLotWithSameNumber(targetBuildingId, number, { excludeLotId: lot.id });
      if (existing) {
        return { success: false, error: lotNumberTakenMessage(number, existing.number) };
      }
    }

    await prisma.lot.update({ where: { id }, data: updateData });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Lot",
      entityId: id!,
      details: { updatedFields: Object.keys(data) },
    });

    revalidatePath(`/patrimoine/immeubles/${lot.buildingId}`);
    revalidatePath(`/patrimoine/immeubles/${lot.buildingId}/lots/${id}`);
    revalidatePath("/patrimoine/lots");
    revalidateSocietyAnalytics(societyId);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[updateLot]", error);
    return { success: false, error: "Erreur lors de la mise à jour du lot" };
  }
}

export async function deleteLot(
  societyId: string,
  lotId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "delete" });

    const lot = await prisma.lot.findFirst({
      where: { id: lotId, building: { societyId } },
      include: { _count: { select: { leases: true } } },
    });
    if (!lot) return { success: false, error: "Lot introuvable" };

    if (lot._count.leases > 0) {
      return {
        success: false,
        error: `Impossible de supprimer : ${lot._count.leases} bail(aux) associé(s) à ce lot. Supprimez les baux d'abord.`,
      };
    }

    await prisma.lot.delete({ where: { id: lotId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Lot",
      entityId: lotId,
      details: { number: lot.number, buildingId: lot.buildingId },
    });

    revalidatePath(`/patrimoine/immeubles/${lot.buildingId}`);
    revalidatePath("/patrimoine/immeubles");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteLot]", error);
    return { success: false, error: "Erreur lors de la suppression du lot" };
  }
}

export async function getLots(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" });
  if (!context) return [];

  return prisma.lot.findMany({
    where: { building: { societyId } },
    include: {
      building: { select: { id: true, name: true, city: true } },
      leases: {
        where: { status: "EN_COURS" },
        select: { currentRentHT: true, paymentFrequency: true },
        take: 1,
      },
      _count: { select: { leases: true } },
    },
    orderBy: [{ building: { name: "asc" } }, { number: "asc" }],
  });
}

/**
 * Lots d'un immeuble pour un sélecteur (ex. lot d'une intervention) :
 * identifiant, numéro et type, triés par numéro. Liste vide hors société.
 */
export async function getBuildingLotOptions(societyId: string, buildingId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" });
  if (!context) return [];

  return prisma.lot.findMany({
    where: { buildingId, building: { societyId } },
    select: { id: true, number: true, lotType: true },
    orderBy: { number: "asc" },
  });
}

/**
 * Liste des lots paginée côté serveur ; décompte par statut sur l'ensemble
 * filtré (toutes pages).
 */
export async function getLotList(societyId: string, query: LotListQuery) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" });
  if (!context) return null;

  const where = buildLotListWhere(societyId, query);
  const orderBy = buildLotListOrderBy(query);
  const [list, byStatus] = await Promise.all([
    fetchListPage({
      page: query.page,
      pageSize: query.pageSize,
      count: () => prisma.lot.count({ where }),
      find: ({ skip, take }) =>
        prisma.lot.findMany({
          where,
          include: {
            building: { select: { id: true, name: true, city: true } },
            leases: {
              where: { status: "EN_COURS" },
              select: { currentRentHT: true, paymentFrequency: true },
              take: 1,
            },
            _count: { select: { leases: true } },
          },
          orderBy,
          skip,
          take,
        }),
    }),
    prisma.lot.groupBy({ by: ["status"], where, _count: { _all: true } }),
  ]);

  const statusCounts: Record<string, number> = {};
  for (const row of byStatus) statusCounts[row.status] = row._count._all;
  return { ...list, statusCounts };
}

export async function getLotById(societyId: string, lotId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" });
  if (!context) return null;

  return prisma.lot.findFirst({
    where: { id: lotId, building: { societyId } },
    include: {
      building: { select: { id: true, name: true, city: true, postalCode: true } },
      leases: {
        where: { status: "EN_COURS" },
        include: {
          tenant: {
            select: {
              id: true,
              entityType: true,
              companyName: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      },
      _count: { select: { leases: true } },
    },
  });
}
