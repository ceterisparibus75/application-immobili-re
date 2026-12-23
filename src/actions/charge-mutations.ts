"use server";

import { chargeRefusal, ChargeIssueError } from "@/lib/charge-preflight";
import { checkChargeDuplicate, DuplicateCharge, type Duplicate } from "@/lib/charge-duplicate";

import { annualCallsWhere } from "./charge-shared";
import { isManualReview, reviewBlocked, matchesReviewYear } from "@/lib/charge-year";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  createChargeCategorySchema,
  updateChargeCategorySchema,
  createChargeSchema,
  updateChargeSchema,
  createSocietyChargeCategorySchema,
  updateSocietyChargeCategorySchema,
  type CreateChargeCategoryInput,
  type UpdateChargeCategoryInput,
  type CreateChargeInput,
  type UpdateChargeInput,
  type CreateSocietyChargeCategoryInput,
  type UpdateSocietyChargeCategoryInput,
} from "@/validations/charge";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { runBuildingRegularization } from "@/actions/charge-shared";

export async function createChargeCategory(
  societyId: string,
  input: CreateChargeCategoryInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const parsed = createChargeCategorySchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const building = await prisma.building.findFirst({
      where: { id: parsed.data.buildingId, societyId },
    });
    if (!building) return { success: false, error: "Immeuble introuvable" };

    const category = await prisma.chargeCategory.create({
      data: { ...parsed.data, societyId },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "ChargeCategory",
      entityId: category.id,
      details: { name: parsed.data.name, buildingId: parsed.data.buildingId },
    });

    revalidatePath("/charges");
    revalidatePath(`/patrimoine/immeubles/${parsed.data.buildingId}`);

    return { success: true, data: { id: category.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createChargeCategory]", error);
    return { success: false, error: "Erreur lors de la création" };
  }
}

export async function updateChargeCategory(
  societyId: string,
  input: UpdateChargeCategoryInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const parsed = updateChargeCategorySchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, ...data } = parsed.data;

    const existing = await prisma.chargeCategory.findFirst({
      where: { id, societyId },
    });
    if (!existing) return { success: false, error: "Catégorie introuvable" };

    if (data.buildingId && data.buildingId !== existing.buildingId) {
      const building = await prisma.building.findFirst({
        where: { id: data.buildingId, societyId },
        select: { id: true },
      });
      if (!building) return { success: false, error: "Immeuble introuvable" };
    }

    await prisma.chargeCategory.update({ where: { id: existing.id }, data });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "ChargeCategory",
      entityId: id,
      details: { updatedFields: Object.keys(data) },
    });

    revalidatePath("/charges");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateChargeCategory]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}


export async function createCharge(
  societyId: string,
  input: CreateChargeInput,
  confirmed?: string
): Promise<ActionResult<{ id: string }> & { duplicate?: Duplicate }> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const parsed = createChargeSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const [building, category] = await Promise.all([
      prisma.building.findFirst({ where: { id: parsed.data.buildingId, societyId } }),
      prisma.chargeCategory.findFirst({
        where: { id: parsed.data.categoryId, societyId },
      }),
    ]);

    if (!building) return { success: false, error: "Immeuble introuvable" };
    if (!category) return { success: false, error: "Catégorie introuvable" };

    const charge = await prisma.$transaction(async tx => {
      await checkChargeDuplicate(tx, {
        societyId, buildings: [parsed.data.buildingId], amount: parsed.data.amount, date: new Date(parsed.data.date),
      }, confirmed);
      return tx.charge.create({
        data: {
          societyId,
          buildingId: parsed.data.buildingId,
          categoryId: parsed.data.categoryId,
          description: parsed.data.description,
          amount: parsed.data.amount,
          date: new Date(parsed.data.date),
          periodStart: new Date(parsed.data.periodStart),
          periodEnd: new Date(parsed.data.periodEnd),
          supplierName: parsed.data.supplierName ?? null,
          isPaid: parsed.data.isPaid,
          invoiceUrl: parsed.data.invoiceUrl ?? null,
        },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Charge",
      entityId: charge.id,
      details: {
        duplicateReviewed: !!confirmed,
        buildingId: parsed.data.buildingId,
        amount: parsed.data.amount,
        description: parsed.data.description,
      },
    });

    revalidatePath("/charges");
    revalidatePath(`/charges/immeubles/${parsed.data.buildingId}`);

    return { success: true, data: { id: charge.id } };
  } catch (error) {
    if (error instanceof DuplicateCharge) return { success: false, error: error.message, duplicate: error.duplicate };
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createCharge]", error);
    return { success: false, error: "Erreur lors de la création" };
  }
}

export async function updateCharge(
  societyId: string,
  input: UpdateChargeInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const parsed = updateChargeSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, date, periodStart, periodEnd, ...rest } = parsed.data;

    const existing = await prisma.charge.findFirst({ where: { id, societyId } });
    if (!existing) return { success: false, error: "Charge introuvable" };

    // Un nouvel immeuble ou une nouvelle catégorie doivent appartenir à la société.
    if (rest.buildingId && rest.buildingId !== existing.buildingId) {
      const building = await prisma.building.findFirst({
        where: { id: rest.buildingId, societyId },
        select: { id: true },
      });
      if (!building) return { success: false, error: "Immeuble introuvable" };
    }
    if (rest.categoryId && rest.categoryId !== existing.categoryId) {
      const category = await prisma.chargeCategory.findFirst({
        where: { id: rest.categoryId, societyId },
        select: { id: true },
      });
      if (!category) return { success: false, error: "Catégorie introuvable" };
    }

    if (existing.bankTransactionId && (rest.isPaid === false || (rest.amount !== undefined && rest.amount !== existing.amount) || (rest.buildingId && rest.buildingId !== existing.buildingId))) {
      return { success: false, error: "Montant, immeuble et règlement protégés par le rapprochement bancaire." };
    }
    const updateData: Record<string, unknown> = { ...rest };
    if (existing.mergedChargeIds?.length) {
      if (existing.isPaid && rest.isPaid === false) return { success: false, error: "Le règlement conservé par la fusion est protégé." };
      delete updateData.invoiceUrl;
    }
    if (existing.invoiceUrl?.startsWith("/documents?documentId=")) delete updateData.invoiceUrl;
    if (date) updateData.date = new Date(date);
    if (periodStart) updateData.periodStart = new Date(periodStart);
    if (periodEnd) updateData.periodEnd = new Date(periodEnd);

    await prisma.charge.update({ where: { id: existing.id, societyId, updatedAt: existing.updatedAt }, data: updateData });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Charge",
      entityId: id,
      details: { updatedFields: Object.keys(parsed.data) },
    });

    revalidatePath("/charges");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateCharge]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function deleteCharge(
  societyId: string,
  chargeId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "delete" });

    const existing = await prisma.charge.findFirst({
      where: { id: chargeId, societyId },
    });
    if (!existing) return { success: false, error: "Charge introuvable" };

    if (existing.bankTransactionId) return { success:false, error:"Une charge rapprochée ne peut pas être supprimée." };
    if (existing.mergedChargeIds?.length) return { success: false, error: "Une charge fusionnée conserve les justificatifs et ne peut pas être supprimée." };
    await prisma.charge.delete({ where: { id: chargeId, societyId, updatedAt: existing.updatedAt, mergedChargeIds: { isEmpty: true } } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Charge",
      entityId: chargeId,
      details: { buildingId: existing.buildingId, amount: existing.amount },
    });

    revalidatePath("/charges");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteCharge]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}


export async function createSocietyChargeCategory(
  societyId: string,
  input: CreateSocietyChargeCategoryInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });
    const parsed = createSocietyChargeCategorySchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map(e => e.message).join(", ") };
    const cat = await prisma.societyChargeCategory.create({
      data: { societyId, ...parsed.data },
    });
    await createAuditLog({ societyId, userId: context.userId, action: "CREATE", entity: "SocietyChargeCategory", entityId: cat.id, details: { name: cat.name } });
    revalidatePath("/charges/bibliotheque");
    return { success: true, data: { id: cat.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createSocietyChargeCategory]", error);
    return { success: false, error: "Erreur lors de la création" };
  }
}

export async function updateSocietyChargeCategory(
  societyId: string,
  input: UpdateSocietyChargeCategoryInput
): Promise<ActionResult> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });
    const parsed = updateSocietyChargeCategorySchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map(e => e.message).join(", ") };
    const { id, ...data } = parsed.data;
    const existing = await prisma.societyChargeCategory.findUnique({ where: { id } });
    if (existing?.isGlobal) return { success: false, error: "Les catégories standards ne peuvent pas être modifiées" };
    if (!existing || existing.societyId !== societyId) return { success: false, error: "Catégorie introuvable" };
    await prisma.societyChargeCategory.update({ where: { id: existing.id }, data });
    revalidatePath("/charges/bibliotheque");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function deleteSocietyChargeCategory(societyId: string, id: string): Promise<ActionResult> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "delete" });
    const existing = await prisma.societyChargeCategory.findUnique({ where: { id } });
    if (existing?.isGlobal) return { success: false, error: "Les catégories standards ne peuvent pas être supprimées" };
    if (!existing || existing.societyId !== societyId) return { success: false, error: "Catégorie introuvable" };
    await prisma.societyChargeCategory.delete({ where: { id: existing.id } });
    revalidatePath("/charges/bibliotheque");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

// ============ COMPTES RENDUS ANNUELS (CRAC) ============


export async function finalizeChargeReport(societyId: string, regularizationId: string,
  reviewed?: { details: Prisma.JsonValue; totalCharges: number; totalProvisions: number; balance: number; periodStart: Date; periodEnd: Date }
): Promise<ActionResult> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });
    const count = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"charge-reports:" + societyId}))`;
      const report = await tx.chargeRegularization.findFirst({
        where: { id: regularizationId, societyId, lease: { societyId, deletedAt: null } },
        include: { lease: { select: { leaseType: true, tenantId: true, lot: { select: { building: { select: { id: true } } } } } } }
      });
      if (!report || isManualReview(report.details) || !matchesReviewYear(report.fiscalYear,report.periodStart,report.periodEnd)) return 0;
      const check = await tx.chargeYearReview.findUnique({where:{leaseId_fiscalYear:{
        leaseId:report.leaseId,fiscalYear:report.fiscalYear
      }}});
      if (reviewBlocked(check)) return 0;
      if (check) {
        const snapshot=report.details as {reviewVersion?:number}|null;
        if (!reviewed || snapshot?.reviewVersion!==check.version) return 0;
        if (check.status==="IMPORTED" && await tx.invoice.findFirst({
          where:annualCallsWhere(societyId,report.leaseId,report.fiscalYear),select:{id:true}
        })) return 0;
      }
    const { count } = await tx.chargeRegularization.updateMany({
      where: {
        id: regularizationId, societyId, isFinalized: false, lease: { leaseType: { not: "MOBILITE" } },
        ...(reviewed && {
          details: { equals: reviewed.details ?? Prisma.DbNull },
          totalCharges: reviewed.totalCharges, totalProvisions: reviewed.totalProvisions, balance: reviewed.balance,
          periodStart: reviewed.periodStart, periodEnd: reviewed.periodEnd,
        }),
      },
      data: { isFinalized: true, finalizedAt: new Date() },
    });
      if (count) {
        // Le refus annule la transition et conserve le brouillon.
        const refusal = await chargeRefusal(tx, societyId, report, false);
        if (refusal) throw new ChargeIssueError(refusal);
      }
      return count;
    }, {isolationLevel:"ReadCommitted"});
    if (count === 0) return { success: false, error: reviewed
      ? "Décompte modifié, déjà finalisé ou indisponible. Actualisez la page avant de continuer."
      : "Régularisation introuvable" };
    revalidatePath("/charges/comptes-rendus");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof ChargeIssueError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de la finalisation" };
  }
}

// ============ RÉGULARISATION AUTOMATIQUE DES CHARGES ============

/**
 * Régularisation annuelle automatique des charges.
 * Compare les provisions appelées aux charges réelles et calcule le solde par bail.
 */
export async function autoRegularizeCharges(
  societyId: string,
  input: {
    buildingId: string;
    onlyReviewed?: boolean;
    fiscalYear: number;
    periodStart: string;
    periodEnd: string;
  }
): Promise<ActionResult<{ regularizations: number; totalBalance: number; warnings: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "charges", permission: "write" });

    const { buildingId, fiscalYear, periodStart, periodEnd } = input;
    const start = new Date(periodStart);
    const end = new Date(periodEnd);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
      return { success: false, error: "Période de régularisation invalide" };
    }

    const building = await prisma.building.findFirst({ where: { id: buildingId, societyId }, select: { id: true } });
    if (!building) return { success: false, error: "Immeuble introuvable" };

    // Calcul unique partagé avec generateAnnualChargeReport (src/actions/charge-shared.ts).
    const run = await runBuildingRegularization({ societyId, buildingId, fiscalYear, onlyReviewed:input.onlyReviewed===true, periodStart: start, periodEnd: end });
    if (!run.ok) return { success: false, error: run.error };
    const { created: regularizationCount, totalBalance, warnings } = run;

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "ChargeRegularization",
      entityId: buildingId,
      details: { fiscalYear, regularizationCount, totalBalance, ...(warnings.length > 0 ? { warnings } : {}) },
    });

    revalidatePath("/charges");
    return {
      success: true,
      data: {
        regularizations: regularizationCount,
        totalBalance,
        warnings,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[autoRegularizeCharges]", error);
    return { success: false, error: "Erreur lors de la régularisation" };
  }
}

