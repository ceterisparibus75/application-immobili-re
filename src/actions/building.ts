"use server";

import { prisma } from "@/lib/prisma";
import { rentAmendmentsInForceSelect, rentInForce, rentRevisionsInForceSelect } from "@/lib/rent-in-force";
import { ForbiddenError } from "@/lib/permissions";
import { checkSubscriptionActive } from "@/lib/plan-limits";
import { createAuditLog } from "@/lib/audit";
import {
  createBuildingSchema,
  updateBuildingSchema,
  additionalAcquisitionSchema,
  type CreateBuildingInput,
  type UpdateBuildingInput,
} from "@/validations/building";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import type { Prisma } from "@/generated/prisma/client";
import { clampPage, pageWindow, totalPages } from "@/lib/list-query";
import {
  buildBuildingListOrderBy,
  buildBuildingListWhere,
  computeBuildingsKpis,
  type BuildingListQuery,
} from "@/lib/lists/building-list";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { emitWebhookEvent } from "@/lib/webhooks/delivery";
import { serializeBuilding } from "@/lib/public-api/serializers";

export async function createBuilding(
  societyId: string,
  input: CreateBuildingInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    const parsed = createBuildingSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const data = parsed.data;

    const building = await prisma.building.create({
      data: {
        societyId,
        name: data.name,
        addressLine1: data.addressLine1,
        addressLine2: data.addressLine2 ?? null,
        city: data.city,
        postalCode: data.postalCode,
        country: data.country,
        buildingType: data.buildingType,
        yearBuilt: data.yearBuilt ?? null,
        totalArea: data.totalArea ?? null,
        marketValue: data.marketValue ?? null,
        netBookValue: data.netBookValue ?? null,
        acquisitionPrice: data.acquisitionPrice ?? null,
        acquisitionFees: data.acquisitionFees ?? null,
        acquisitionTaxes: data.acquisitionTaxes ?? null,
        acquisitionOtherCosts: data.acquisitionOtherCosts ?? null,
        acquisitionDate: data.acquisitionDate ? new Date(data.acquisitionDate) : null,
        worksCost: data.worksCost ?? null,
        description: data.description ?? null,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Building",
      entityId: building.id,
      details: { name: building.name, city: building.city },
    });

    // Webhook « building.created » (API publique, offre Enterprise) : jamais bloquant.
    await emitWebhookEvent(societyId, "building.created", () => serializeBuilding(building));

    revalidatePath("/patrimoine/immeubles");
    revalidatePath("/dashboard");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { id: building.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[createBuilding]", error);
    return { success: false, error: "Erreur lors de la création de l'immeuble" };
  }
}

export async function updateBuilding(
  societyId: string,
  input: UpdateBuildingInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = updateBuildingSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, ...data } = parsed.data;

    // Vérifier que l'immeuble appartient à cette société
    const existing = await prisma.building.findFirst({
      where: { id, societyId },
    });
    if (!existing) {
      return { success: false, error: "Immeuble introuvable" };
    }

    // Mise à jour partielle : un champ absent (undefined) ne change rien ;
    // seuls null ou une chaîne vide vident le champ.
    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined) {
        continue;
      } else if (value === "" || value === null) {
        updateData[key] = null;
      } else if (key === "acquisitionDate") {
        // Prisma attend un objet Date, pas une chaîne ISO
        updateData[key] = new Date(value as string);
      } else {
        updateData[key] = value;
      }
    }

    await prisma.building.update({
      where: { id },
      data: updateData,
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Building",
      entityId: id!,
      details: { updatedFields: Object.keys(data) },
    });

    revalidatePath("/patrimoine/immeubles");
    revalidatePath(`/patrimoine/immeubles/${id}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[updateBuilding]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function deleteBuilding(
  societyId: string,
  buildingId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const building = await prisma.building.findFirst({
      where: { id: buildingId, societyId },
      select: { id: true },
    });
    if (!building) return { success: false, error: "Immeuble introuvable" };

    // Vérifier l'absence de lots (la relation Lot→Building est Restrict en base)
    const lotCount = await prisma.lot.count({
      where: { buildingId: building.id, building: { societyId } },
    });
    if (lotCount > 0) {
      return {
        success: false,
        error: `Impossible de supprimer : ${lotCount} lot(s) rattaché(s) à cet immeuble. Supprimez d'abord chaque lot.`,
      };
    }

    const { count } = await prisma.building.deleteMany({
      where: { id: building.id, societyId },
    });
    if (count === 0) return { success: false, error: "Immeuble introuvable" };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Building",
      entityId: buildingId,
    });

    revalidatePath("/patrimoine/immeubles");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[deleteBuilding]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

const BUILDING_INCLUDE = {
  lots: {
    select: {
      id: true,
      number: true,
      status: true,
      currentRent: true,
      area: true,
      leases: {
        where: { status: "EN_COURS" as const },
        select: {
          id: true,
          currentRentHT: true,
          paymentFrequency: true,
          endDate: true,
          rentRevisions: rentRevisionsInForceSelect, amendments: rentAmendmentsInForceSelect,
        },
        take: 1,
      },
    },
  },
  propertyValuations: {
    where: { status: "COMPLETED" as const },
    orderBy: { valuationDate: "desc" as const },
    take: 1,
    select: { estimatedValueMid: true, valuationDate: true },
  },
  _count: { select: { lots: true, diagnostics: true, maintenances: true } },
  additionalAcquisitions: {
    select: {
      id: true,
      label: true,
      acquisitionPrice: true,
      acquisitionFees: true,
      acquisitionTaxes: true,
      otherCosts: true,
    },
  },
} as const;

type BuildingWithInclude = Prisma.BuildingGetPayload<{ include: typeof BUILDING_INCLUDE }>;
type BuildingWithMetrics = BuildingWithInclude & {
  occupiedLots: number;
  totalLots: number;
  occupancyRate: number;
  annualRent: number;
  totalCost: number;
  yieldRate: number | null;
};

function computeBuildingMetrics(
  b: BuildingWithInclude
): BuildingWithMetrics {
  const FREQ_MULT: Record<string, number> = { MENSUEL: 12, TRIMESTRIEL: 4, SEMESTRIEL: 2, ANNUEL: 1 };
  const occupiedLots = b.lots.filter((l) => l.status === "OCCUPE").length;
  const totalLots = b.lots.length;
  const occupancyRate = totalLots > 0 ? Math.round((occupiedLots / totalLots) * 100) : 0;
  // Loyer en vigueur : une révision validée en avance ne compte qu'à sa date d'effet.
  const now = new Date();
  const annualRent = b.lots.reduce((sum, lot) => sum + lot.leases.reduce((s, lease) => s + rentInForce(lease, now) * (FREQ_MULT[lease.paymentFrequency] ?? 12), 0), 0);
  const baseCost = (b.acquisitionPrice ?? 0) + (b.acquisitionFees ?? 0) + (b.acquisitionTaxes ?? 0) + (b.acquisitionOtherCosts ?? 0) + (b.worksCost ?? 0);
  const additionalCost = b.additionalAcquisitions.reduce((sum, a) => sum + a.acquisitionPrice + (a.acquisitionFees ?? 0) + (a.acquisitionTaxes ?? 0) + (a.otherCosts ?? 0), 0);
  const totalCost = baseCost + additionalCost;
  const yieldRate = totalCost > 0 ? (annualRent / totalCost) * 100 : null;
  return { ...b, occupiedLots, totalLots, occupancyRate, annualRent, totalCost, yieldRate };
}

export async function getBuildings(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId);
  if (!context) return [];

  const buildings = await prisma.building.findMany({
    where: { societyId },
    include: BUILDING_INCLUDE,
    orderBy: { name: "asc" },
    // Plafond défensif : au-delà de 200 immeubles, utiliser getBuildingsPaginated
    take: 200,
  });

  return buildings.map(computeBuildingMetrics);
}

/**
 * Liste des immeubles paginée côté serveur. Les indicateurs (lots,
 * occupation, revenus, coût complet, valeur vénale) portent sur l'ensemble
 * filtré et exigent le loyer en vigueur et le coût de chaque immeuble (non
 * agrégeables en SQL) : l'ensemble filtré est donc chargé une fois, trié en
 * base, puis découpé en pages sur le serveur (un patrimoine compte rarement
 * plus de quelques centaines d'immeubles).
 */
export async function getBuildingList(societyId: string, query: BuildingListQuery) {
  const context = await getOptionalSocietyActionContext(societyId);
  if (!context) return null;

  const where = buildBuildingListWhere(societyId, query);
  const orderBy = buildBuildingListOrderBy(query);
  const [allFiltered, cityRows] = await Promise.all([
    prisma.building.findMany({ where, include: BUILDING_INCLUDE, orderBy }),
    // Villes de la société (options du filtre), indépendamment des autres critères.
    prisma.building.findMany({ where: { societyId }, select: { city: true }, distinct: ["city"], orderBy: { city: "asc" } }),
  ]);

  const kpis = computeBuildingsKpis(
    allFiltered.map((b) => {
      const m = computeBuildingMetrics(b);
      return {
        occupiedLots: m.occupiedLots,
        totalLots: m.totalLots,
        annualRent: m.annualRent,
        totalCost: m.totalCost,
        venalValue: b.propertyValuations?.[0]?.estimatedValueMid ?? null,
      };
    }),
  );

  const total = allFiltered.length;
  const page = clampPage(query.page, total, query.pageSize);
  const { skip, take } = pageWindow(page, query.pageSize);
  return {
    data: allFiltered.slice(skip, skip + take).map(computeBuildingMetrics),
    total,
    page,
    pageSize: query.pageSize,
    totalPages: totalPages(total, query.pageSize),
    kpis,
    cities: cityRows.map((r) => r.city).filter(Boolean),
  };
}

export async function getBuildingsPaginated(
  societyId: string,
  opts: { page?: number; pageSize?: number; search?: string } = {}
) {
  const context = await getOptionalSocietyActionContext(societyId);
  if (!context) return { data: [], total: 0, page: 1, pageSize: 50 };

  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, opts.pageSize ?? 20));
  const skip = (page - 1) * pageSize;

  const where: Prisma.BuildingWhereInput = { societyId };
  if (opts.search) {
    where.OR = [
      { name: { contains: opts.search, mode: "insensitive" } },
      { city: { contains: opts.search, mode: "insensitive" } },
      { addressLine1: { contains: opts.search, mode: "insensitive" } },
    ];
  }

  const [buildings, total] = await prisma.$transaction([
    prisma.building.findMany({
      where,
      include: BUILDING_INCLUDE,
      orderBy: { name: "asc" },
      take: pageSize,
      skip,
    }),
    prisma.building.count({ where }),
  ]);

  return { data: buildings.map(computeBuildingMetrics), total, page, pageSize };
}

export async function getBuildingById(societyId: string, buildingId: string) {
  const context = await getOptionalSocietyActionContext(societyId);
  if (!context) return null;

  return prisma.building.findFirst({
    where: { id: buildingId, societyId },
    include: {
      society: { select: { id: true, name: true, legalForm: true } },
      lots: {
        orderBy: { number: "asc" },
        include: {
          _count: { select: { leases: true } },
          leases: {
            where: { status: "EN_COURS" },
            select: {
              id: true,
              status: true,
              currentRentHT: true,
              paymentFrequency: true,
              tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
            },
          },
        },
      },
      diagnostics: { orderBy: { expiresAt: "asc" } },
      maintenances: { orderBy: { scheduledAt: "desc" }, take: 10 },
      documents: {
        orderBy: { createdAt: "desc" },
        select: { id: true, fileName: true, fileUrl: true, category: true, description: true, createdAt: true, expiresAt: true },
      },
      _count: { select: { lots: true, diagnostics: true, maintenances: true, documents: true } },
      additionalAcquisitions: {
        select: {
          id: true,
          label: true,
          acquisitionDate: true,
          acquisitionPrice: true,
          acquisitionFees: true,
          acquisitionTaxes: true,
          otherCosts: true,
          description: true,
        },
        orderBy: { acquisitionDate: "asc" },
      },
      propertyValuations: {
        where: { status: "COMPLETED" },
        orderBy: { valuationDate: "desc" },
        take: 1,
        select: {
          id: true,
          valuationDate: true,
          estimatedValueMid: true,
          status: true,
          expertReports: {
            orderBy: { reportDate: "desc" },
            take: 1,
            select: { reportDate: true, expertName: true },
          },
        },
      },
    },
  });
}

// ── Acquisitions complémentaires ──────────────────────────────────────────

export type CreateAdditionalAcquisitionInput = {
  label: string;
  acquisitionDate: string;
  acquisitionPrice: number;
  acquisitionFees?: number | null;
  acquisitionTaxes?: number | null;
  otherCosts?: number | null;
  description?: string | null;
};

export async function createAdditionalAcquisition(
  societyId: string,
  buildingId: string,
  input: CreateAdditionalAcquisitionInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    const parsed = additionalAcquisitionSchema.safeParse({ ...input, buildingId });
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const acquisitionDate = new Date(parsed.data.acquisitionDate);
    if (isNaN(acquisitionDate.getTime())) {
      return { success: false, error: "La date d'acquisition est invalide" };
    }

    // Vérifier que l'immeuble appartient à la société
    const building = await prisma.building.findFirst({ where: { id: buildingId, societyId } });
    if (!building) return { success: false, error: "Immeuble introuvable" };

    const acquisition = await prisma.additionalAcquisition.create({
      data: {
        buildingId,
        societyId,
        label: parsed.data.label.trim(),
        acquisitionDate,
        acquisitionPrice: parsed.data.acquisitionPrice,
        acquisitionFees: parsed.data.acquisitionFees ?? null,
        acquisitionTaxes: parsed.data.acquisitionTaxes ?? null,
        otherCosts: parsed.data.otherCosts ?? null,
        description: parsed.data.description?.trim() || null,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "AdditionalAcquisition",
      entityId: acquisition.id,
      details: { buildingId, label: input.label },
    });

    revalidatePath(`/patrimoine/immeubles/${buildingId}`);
    return { success: true, data: { id: acquisition.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createAdditionalAcquisition]", error);
    return { success: false, error: "Erreur lors de l'ajout de l'acquisition" };
  }
}

export async function deleteAdditionalAcquisition(
  societyId: string,
  acquisitionId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const acquisition = await prisma.additionalAcquisition.findFirst({
      where: { id: acquisitionId, societyId },
    });
    if (!acquisition) return { success: false, error: "Acquisition introuvable" };

    await prisma.additionalAcquisition.delete({ where: { id: acquisitionId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "AdditionalAcquisition",
      entityId: acquisitionId,
      details: { buildingId: acquisition.buildingId },
    });

    revalidatePath(`/patrimoine/immeubles/${acquisition.buildingId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteAdditionalAcquisition]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}
