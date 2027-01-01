"use server";

import { readInScope } from "@/lib/reprise-scope";
import { bankSelection, isBankDocument } from "@/lib/bank-document";
import { protectedFileLink } from "@/lib/society-storage";

import { prisma } from "@/lib/prisma";
import { rentInForce, rentRevisionsInForceSelect } from "@/lib/rent-in-force";
import { getOccupyingLeaseWhere, isLeaseOccupyingAt, lotOccupancyPredicate, lotOccupancyRelationsSelect, occupancyLeaseSelect } from "@/lib/reports/lease-scope";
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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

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
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "delete" });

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

/**
 * Lots d'un immeuble pour la liste et ses indicateurs (A349, audit du 15/12/2026) :
 * occupation et loyer en vigueur à `asOf` selon la règle des rapports
 * (`src/lib/reports/lease-scope.ts`) — un bail qui n'a pas commencé n'occupe
 * pas le lot et ne porte aucun loyer, même si sa création a passé le lot à
 * OCCUPE. Les baux chargés sont ceux qui occupent le lot (lot principal) ;
 * avenants de loyer et de lots réunis (`reportLeaseAmendmentsSelect`).
 */
function buildingInclude(asOf: Date) {
  return {
    lots: {
      select: {
        id: true,
        number: true,
        status: true,
        currentRent: true,
        area: true,
        ...lotOccupancyRelationsSelect(asOf),
        leases: {
          where: getOccupyingLeaseWhere(asOf),
          select: {
            ...occupancyLeaseSelect,
            currentRentHT: true,
            paymentFrequency: true,
            rentRevisions: rentRevisionsInForceSelect,
          },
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
  } as const satisfies Prisma.BuildingInclude;
}

type BuildingWithInclude = Prisma.BuildingGetPayload<{ include: ReturnType<typeof buildingInclude> }>;
type BuildingLotWithOccupancy = BuildingWithInclude["lots"][number] & {
  /** Occupé à la date du calcul (règle des rapports) — le statut stocké n'est pas modifié. */
  occupiedNow: boolean;
};
type BuildingWithMetrics = Omit<BuildingWithInclude, "lots"> & {
  /** Lots avec leur bail en vigueur seul (`leases[0]`, plus récent d'abord). */
  lots: BuildingLotWithOccupancy[];
  occupiedLots: number;
  totalLots: number;
  occupancyRate: number;
  annualRent: number;
  totalCost: number;
  yieldRate: number | null;
};

function computeBuildingMetrics(
  b: BuildingWithInclude,
  now: Date = new Date(),
): BuildingWithMetrics {
  const FREQ_MULT: Record<string, number> = { MENSUEL: 12, TRIMESTRIEL: 4, SEMESTRIEL: 2, ANNUEL: 1 };
  const isOccupied = lotOccupancyPredicate(b.lots, now);
  const lots: BuildingLotWithOccupancy[] = b.lots.map((lot) => ({
    ...lot,
    occupiedNow: isOccupied(lot),
    leases: lot.leases
      .filter((lease) => isLeaseOccupyingAt(lease, now))
      .sort((x, y) => new Date(y.startDate).getTime() - new Date(x.startDate).getTime())
      .slice(0, 1),
  }));
  const occupiedLots = lots.filter((l) => l.occupiedNow).length;
  const totalLots = lots.length;
  const occupancyRate = totalLots > 0 ? Math.round((occupiedLots / totalLots) * 100) : 0;
  // Loyer en vigueur : une révision validée en avance ne compte qu'à sa date d'effet.
  const annualRent = lots.reduce((sum, lot) => sum + lot.leases.reduce((s, lease) => s + rentInForce(lease, now) * (FREQ_MULT[lease.paymentFrequency] ?? 12), 0), 0);
  const baseCost = (b.acquisitionPrice ?? 0) + (b.acquisitionFees ?? 0) + (b.acquisitionTaxes ?? 0) + (b.acquisitionOtherCosts ?? 0) + (b.worksCost ?? 0);
  const additionalCost = b.additionalAcquisitions.reduce((sum, a) => sum + a.acquisitionPrice + (a.acquisitionFees ?? 0) + (a.acquisitionTaxes ?? 0) + (a.otherCosts ?? 0), 0);
  const totalCost = baseCost + additionalCost;
  const yieldRate = totalCost > 0 ? (annualRent / totalCost) * 100 : null;
  return { ...b, lots, occupiedLots, totalLots, occupancyRate, annualRent, totalCost, yieldRate };
}

export async function getBuildings(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" });
  if (!context) return [];

  const buildings = await prisma.building.findMany({
    where: { societyId },
    include: buildingInclude(new Date()),
    orderBy: { name: "asc" },
    // Plafond défensif : au-delà de 200 immeubles, utiliser getBuildingsPaginated
    take: 200,
  });

  return buildings.map((b) => computeBuildingMetrics(b));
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
  const context = await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" });
  if (!context) return null;

  const where = buildBuildingListWhere(societyId, query);
  const orderBy = buildBuildingListOrderBy(query);
  const [allFiltered, cityRows] = await Promise.all([
    prisma.building.findMany({ where, include: buildingInclude(new Date()), orderBy }),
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
    data: allFiltered.slice(skip, skip + take).map((b) => computeBuildingMetrics(b)),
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
  const context = await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" });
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
      include: buildingInclude(new Date()),
      orderBy: { name: "asc" },
      take: pageSize,
      skip,
    }),
    prisma.building.count({ where }),
  ]);

  return { data: buildings.map((b) => computeBuildingMetrics(b)), total, page, pageSize };
}

export async function getBuildingById(societyId: string, buildingId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" });
  if (!context) return null;

  const analyst = await getOptionalSocietyActionContext(societyId, {
    module: "patrimoine", permission: "read", minRole: "COMPTABLE",
  });
  const canReadAnalysis = analyst?.userId === context.userId;
  const building = await readInScope(societyId, (db) => db.building.findFirst({
    where: { id: buildingId, societyId },
    include: {
      society: { select: { id: true, name: true, legalForm: true } },
      lots: {
        orderBy: { number: "asc" },
        include: {
          _count: { select: { leases: true } },
          // Baux EN_COURS, y compris un bail signé qui n'a pas commencé (A349) : la fiche
          // affiche le bail en vigueur, à défaut le bail à venir signalé « à compter du ».
          leases: {
            where: { status: "EN_COURS", deletedAt: null },
            orderBy: { startDate: "asc" },
            select: {
              id: true,
              status: true,
              startDate: true,
              currentRentHT: true,
              paymentFrequency: true,
              tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
            },
          },
        },
      },
      diagnostics: {
        select: { id: true, type: true, performedAt: true, expiresAt: true, result: true, fileStoragePath: true,
          fileUrl: true, aiAnalyzedAt: true, aiAnalysis: canReadAnalysis },
        orderBy: { expiresAt: "asc" } },
      maintenances: { orderBy: { scheduledAt: "desc" }, take: 10 },
      documents: {
        where: { societyId, deletedAt: null },
        orderBy: { createdAt: "desc" },
        select: { id: true, ...bankSelection, fileUrl: true, description: true, createdAt: true, expiresAt: true },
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
  }));
  if (!building) return null;
  const admin = building.documents?.some(isBankDocument)
    ? await getOptionalSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "read" }) : null;
  return {
    ...building,
    diagnostics: building.diagnostics?.map(diag => {
      const href = protectedFileLink("diagnostic", diag.id, societyId, diag.fileStoragePath, diag.fileUrl);
      const external = !diag.fileStoragePath && diag.fileUrl?.startsWith("https://") &&
        !diag.fileUrl.includes("/storage/v1/object/") ? diag.fileUrl : null;
      return { id: diag.id, type: diag.type, performedAt: diag.performedAt, expiresAt: diag.expiresAt,
        result: diag.result, aiAnalyzedAt: diag.aiAnalyzedAt, aiAnalysis: canReadAnalysis ? diag.aiAnalysis : null,
        fileUrl: href || external };
    }),
    documents: building.documents?.filter(doc => admin?.userId === context.userId || !isBankDocument(doc))
      .map(({ id, fileName, fileUrl, storagePath, category, description, createdAt, expiresAt }) => ({
        id, fileName, category, description, createdAt, expiresAt, fileUrl: protectedFileLink("document", id, societyId, storagePath, fileUrl),
      })),
  };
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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "delete" });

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
