"use server";

import { tenantHistoriesSelect } from "@/lib/lease-state-at";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { runBuildingRegularization } from "@/actions/charge-shared";

export async function getChargeCategories(societyId: string, buildingId?: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "charges", permission: "read" });
  if (!context) return [];

  return prisma.chargeCategory.findMany({
    where: {
      societyId,
      ...(buildingId ? { buildingId } : {}),
    },
    include: {
      building: { select: { id: true, name: true } },
      _count: { select: { charges: true } },
    },
    orderBy: [{ building: { name: "asc" } }, { name: "asc" }],
  });
}

// ─── Charges (dépenses) ───────────────────────────────────────────────────────


export async function getChargesPaginated(
  societyId: string,
  params: {
    page?: number;
    pageSize?: number;
    search?: string;
    sortBy?: string;
    sortOrder?: "asc" | "desc";
    filters?: Record<string, string>;
  } = {}
) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "charges", permission: "read" });
  if (!context) return { data: [], total: 0 };

  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 25;
  const skip = (page - 1) * pageSize;

  const where: Record<string, unknown> = { societyId };

  if (params.search) {
    const q = params.search;
    where.OR = [
      { description: { contains: q, mode: "insensitive" } },
      { supplierName: { contains: q, mode: "insensitive" } },
      { category: { name: { contains: q, mode: "insensitive" } } },
    ];
  }

  if (params.filters?.buildingId) where.buildingId = params.filters.buildingId;
  if (params.filters?.isPaid === "true") where.isPaid = true;
  else if (params.filters?.isPaid === "false") where.isPaid = false;
  const nature = params.filters?.nature;
  if (nature && ["PROPRIETAIRE", "RECUPERABLE", "MIXTE"].includes(nature)) where.category = { nature };

  type OrderBy = Record<string, "asc" | "desc">;
  let orderBy: OrderBy[] = [{ date: "desc" }];
  if (params.sortBy) {
    orderBy = [{ [params.sortBy]: params.sortOrder ?? "asc" }];
  }

  const [data, total] = await Promise.all([
    prisma.charge.findMany({
      where,
      include: {
        supplierInvoice: { where: { societyId }, select: { id: true, bankJournalEntryId:true } },
        category: { select: { id: true, name: true, nature: true, recoverableRate: true } },
        building: { select: { id: true, name: true, city: true } },
      },
      orderBy,
      skip,
      take: pageSize,
    }),
    prisma.charge.count({ where }),
  ]);

  return { data, total };
}

export async function getCharges(societyId: string, buildingId?: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "charges", permission: "read" });
  if (!context) return [];

  return prisma.charge.findMany({
    where: {
      societyId,
      ...(buildingId ? { buildingId } : {}),
    },
    include: {
      category: { select: { id: true, name: true, nature: true, recoverableRate: true } },
      building: { select: { id: true, name: true, city: true } },
    },
    orderBy: [{ date: "desc" }],
  });
}

export async function getChargeById(societyId: string, chargeId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "charges", permission: "read" });
  if (!context) return null;

  return prisma.charge.findFirst({
    where: { id: chargeId, societyId },
    include: {
      category: true,
      building: { select: { id: true, name: true, city: true } },
    },
  });
}

// ============ BDD SOCIÉTÉ ============

export async function getSocietyChargeCategories(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "charges", permission: "read" });
  if (!context) return [];
  return prisma.societyChargeCategory.findMany({
    where: {
      OR: [
        { societyId },
        { societyId: null, isGlobal: true },
      ],
      isActive: true,
    },
    orderBy: [{ isGlobal: "desc" }, { name: "asc" }],
  });
}


export async function getChargeRegularizations(societyId: string, buildingId?: string, fiscalYear?: number) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "charges", permission: "read" });
  if (!context) return [];
  return prisma.chargeRegularization.findMany({
    where: {
      societyId, fiscalYear,
      ...(buildingId && { lease: { OR: [
        { lot: { buildingId } }, { leaseLots: { some: { lot: { buildingId } } } },
      ] } }),
    },
    include: {
      lease: {
        include: {
          tenantHistories: tenantHistoriesSelect,
          leaseLots: { select: { lot: { select: { id: true, number: true, building: { select: { name: true } } } } } },
          invoices: {
            where: { societyId, status: { not: "ANNULEE" }, OR: [
              { invoiceType: "REGULARISATION_CHARGES" },
              { invoiceType: "AVOIR", creditNoteForId: null, note: { startsWith: "Régularisation des charges" } },
            ] },
            select: { id: true, invoiceType: true, status: true, periodStart: true, periodEnd: true },
          },
          tenant: { select: { id: true, firstName: true, lastName: true, companyName: true, entityType: true, email: true } },
          lot: { include: { building: { select: { id: true, name: true, city: true } } } },
        },
      },
      deliveries: {
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
    orderBy: [{ fiscalYear: "desc" }, { createdAt: "desc" }],
  });
}

export async function generateAnnualChargeReport(
  societyId: string,
  buildingId: string,
  year: number
): Promise<ActionResult<{ created: number; warnings: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const building = await prisma.building.findFirst({ where: { id: buildingId, societyId }, select: { id: true } });
    if (!building) return { success: false, error: "Immeuble introuvable" };

    // Calcul unique partagé avec autoRegularizeCharges (src/actions/charge-shared.ts).
    const run = await runBuildingRegularization({
      societyId,
      buildingId,
      fiscalYear: year,
      periodStart: new Date(year, 0, 1),
      // Jour civil du 31/12 (A13) : « 31/12 23:59:59 » sur un serveur en UTC
      // tombe le 01/01 à Paris et ajoutait un jour à l'exercice.
      periodEnd: new Date(year, 11, 31),
    });
    if (!run.ok) return { success: false, error: run.error };
    const { created, warnings } = run;

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "ChargeRegularization",
      entityId: buildingId,
      details: { buildingId, year, count: created, ...(warnings.length > 0 ? { warnings } : {}) },
    });

    revalidatePath("/charges/comptes-rendus");
    return { success: true, data: { created, warnings } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[generateAnnualChargeReport]", error);
    return { success: false, error: "Erreur lors de la génération : " + (error instanceof Error ? error.message : String(error)) };
  }
}

