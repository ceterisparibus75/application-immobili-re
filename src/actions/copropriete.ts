"use server";

import { prisma } from "@/lib/prisma";
import { startOfAccountingDay } from "@/lib/accounting-dates";
import { assemblyNotHeldMessage, formatParisDay } from "@/lib/copro-assembly-held";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  createCoproprieteSchema,
  updateCoproprieteSchema,
  createCoproLotSchema,
  updateCoproLotSchema,
  createCoproBudgetSchema,
  createAssemblySchema,
  updateAssemblySchema,
  createResolutionSchema,
  recordVoteSchema,
  type CreateCoproprieteInput,
  type UpdateCoproprieteInput,
  type CreateCoproLotInput,
  type UpdateCoproLotInput,
  type CreateCoproBudgetInput,
  type CreateAssemblyInput,
  type UpdateAssemblyInput,
  type CreateResolutionInput,
  type RecordVoteInput,
} from "@/validations/copropriete";
import { ForbiddenError } from "@/lib/permissions";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";

/* ─── Copropriété CRUD ──────────────────────────────────────────────── */

export async function createCopropriete(
  societyId: string,
  input: CreateCoproprieteInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = createCoproprieteSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const copro = await prisma.copropriete.create({
      data: { societyId, ...parsed.data },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Copropriete",
      entityId: copro.id,
    });

    revalidatePath("/copropriete");
    return { success: true, data: { id: copro.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createCopropriete]", error);
    return { success: false, error: "Erreur lors de la création" };
  }
}

export async function updateCopropriete(
  societyId: string,
  input: UpdateCoproprieteInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = updateCoproprieteSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const { id, ...data } = parsed.data;
    await prisma.copropriete.update({ where: { id, societyId }, data });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Copropriete",
      entityId: id,
    });

    revalidatePath("/copropriete");
    return { success: true, data: { id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateCopropriete]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function deleteCopropriete(
  societyId: string,
  coproprieteId: string
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "delete" });

    await prisma.copropriete.delete({ where: { id: coproprieteId, societyId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Copropriete",
      entityId: coproprieteId,
    });

    revalidatePath("/copropriete");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteCopropriete]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

/* ─── Cloisonnement par société ─────────────────────────────────────── */

// Chaque identifiant reçu par une action doit être rattaché, via sa
// copropriété, à la société contrôlée par requireSocietyActionContext.
async function findCoproprieteInSociety(coproprieteId: string, societyId: string) {
  return prisma.copropriete.findFirst({
    where: { id: coproprieteId, societyId },
    select: { id: true },
  });
}

async function findCoproLotInSociety(lotId: string, societyId: string) {
  return prisma.coproLot.findFirst({
    where: { id: lotId, copropriete: { societyId } },
    select: { id: true, coproprieteId: true },
  });
}

async function findCoproBudgetInSociety(budgetId: string, societyId: string) {
  return prisma.coproBudget.findFirst({
    where: { id: budgetId, copropriete: { societyId } },
    select: { id: true, coproprieteId: true, status: true },
  });
}

async function findAssemblyInSociety(assemblyId: string, societyId: string) {
  return prisma.coproAssembly.findFirst({
    where: { id: assemblyId, copropriete: { societyId } },
    select: { id: true, coproprieteId: true, date: true, status: true },
  });
}

/* ─── Lots de copropriété ───────────────────────────────────────────── */

export async function createCoproLot(
  societyId: string,
  input: CreateCoproLotInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = createCoproLotSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    if (!(await findCoproprieteInSociety(parsed.data.coproprieteId, societyId))) {
      return { success: false, error: "Copropriété introuvable" };
    }

    const lot = await prisma.coproLot.create({ data: parsed.data });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "CoproLot",
      entityId: lot.id,
    });

    revalidatePath("/copropriete");
    return { success: true, data: { id: lot.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createCoproLot]", error);
    return { success: false, error: "Erreur lors de la création du lot" };
  }
}

export async function updateCoproLot(
  societyId: string,
  input: UpdateCoproLotInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = updateCoproLotSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const { id, ...data } = parsed.data;
    const existing = await findCoproLotInSociety(id, societyId);
    if (!existing) return { success: false, error: "Lot introuvable" };
    if (data.coproprieteId && data.coproprieteId !== existing.coproprieteId) {
      return { success: false, error: "Le lot ne peut pas changer de copropriété" };
    }

    await prisma.coproLot.update({ where: { id: existing.id }, data });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "CoproLot",
      entityId: id,
    });

    revalidatePath("/copropriete");
    return { success: true, data: { id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateCoproLot]", error);
    return { success: false, error: "Erreur lors de la mise à jour du lot" };
  }
}

export async function deleteCoproLot(
  societyId: string,
  lotId: string
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "delete" });

    const { count } = await prisma.coproLot.deleteMany({
      where: { id: lotId, copropriete: { societyId } },
    });
    if (count === 0) return { success: false, error: "Lot introuvable" };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "CoproLot",
      entityId: lotId,
    });

    revalidatePath("/copropriete");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteCoproLot]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

/* ─── Budget prévisionnel ───────────────────────────────────────────── */

export async function createCoproBudget(
  societyId: string,
  input: CreateCoproBudgetInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = createCoproBudgetSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    if (!(await findCoproprieteInSociety(parsed.data.coproprieteId, societyId))) {
      return { success: false, error: "Copropriété introuvable" };
    }

    const budget = await prisma.coproBudget.create({ data: parsed.data });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "CoproBudget",
      entityId: budget.id,
    });

    revalidatePath("/copropriete");
    return { success: true, data: { id: budget.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createCoproBudget]", error);
    return { success: false, error: "Erreur lors de la création du budget" };
  }
}

/**
 * Décisions sur un budget de copropriété (A586 et décision de l'utilisateur
 * du 17/12/2026, « historique des décisions ») : chaque soumission,
 * approbation ou rejet est conservé dans `CoproBudgetDecision` (date,
 * assemblée, auteur). Transitions autorisées :
 *  - soumission : brouillon → soumis ;
 *  - approbation : brouillon, soumis ou rejeté → approuvé. Un budget rejeté
 *    n'est réapprouvé que par une assemblée ULTÉRIEURE à celle du rejet ;
 *    la trace du rejet reste. Un budget approuvé ne l'est qu'une fois : sa
 *    décision (assemblée et date) n'est jamais remplacée ;
 *  - rejet : brouillon ou soumis → rejeté.
 * Assemblée indiquée pour une approbation ou un rejet (décision de
 * l'utilisateur du 17/12/2026, « assemblée déjà tenue ») : elle doit avoir
 * été tenue — clôturée, ou date passée — et ne pas être annulée ; une
 * assemblée à venir est refusée.
 * Écriture conditionnée au statut lu (une seule ligne, atomique) et décision
 * enregistrée dans la même transaction : deux demandes simultanées ne
 * produisent qu'une décision.
 */
const BUDGET_TRANSITIONS = {
  SUBMITTED: ["DRAFT"],
  APPROVED: ["DRAFT", "SUBMITTED", "REJECTED"],
  REJECTED: ["DRAFT", "SUBMITTED"],
} as const;

type BudgetDecision = keyof typeof BUDGET_TRANSITIONS;

const DECISION_LABELS: Record<BudgetDecision, { verb: string; done: string; error: string }> = {
  SUBMITTED: { verb: "soumis", done: "soumis", error: "Erreur lors de la soumission" },
  APPROVED: { verb: "approuvé", done: "approuvé", error: "Erreur lors de l'approbation" },
  REJECTED: { verb: "rejeté", done: "rejeté", error: "Erreur lors du rejet" },
};

function refusedTransitionMessage(decision: BudgetDecision, status: string | undefined): string {
  if (status === "APPROVED") {
    return decision === "APPROVED"
      ? "Ce budget est déjà approuvé : la décision initiale (assemblée et date) est conservée"
      : "Ce budget est approuvé : sa décision ne peut plus être modifiée";
  }
  if (status === decision) return `Ce budget est déjà ${DECISION_LABELS[decision].done}`;
  return `Ce budget ne peut pas être ${DECISION_LABELS[decision].verb} dans son état actuel`;
}

async function recordBudgetDecision(
  societyId: string,
  budgetId: string,
  decision: BudgetDecision,
  assemblyId: string | undefined,
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: decision === "SUBMITTED" ? "GESTIONNAIRE" : "ADMIN_SOCIETE", module: "patrimoine", permission: "write" });

    const budget = await findCoproBudgetInSociety(budgetId, societyId);
    if (!budget) return { success: false, error: "Budget introuvable" };

    let assembly: Awaited<ReturnType<typeof findAssemblyInSociety>> = null;
    if (assemblyId) {
      assembly = await findAssemblyInSociety(assemblyId, societyId);
      if (!assembly || assembly.coproprieteId !== budget.coproprieteId) {
        return { success: false, error: "Assemblée générale introuvable" };
      }
    }

    // Une assemblée ne décide qu'une fois tenue (approbation initiale comprise).
    if (assembly) {
      if (assembly.status === "CANCELLED") {
        return { success: false, error: "L'assemblée générale est annulée : elle ne peut pas décider du budget" };
      }
      const notHeld = assemblyNotHeldMessage(assembly, new Date());
      if (notHeld) return { success: false, error: notHeld };
    }

    const allowed: readonly string[] = BUDGET_TRANSITIONS[decision];
    if (!allowed.includes(budget.status)) {
      return { success: false, error: refusedTransitionMessage(decision, budget.status) };
    }

    // Réapprobation d'un budget rejeté : par une assemblée ultérieure au rejet.
    if (decision === "APPROVED" && budget.status === "REJECTED") {
      if (!assembly) {
        return { success: false, error: "Un budget rejeté ne peut être réapprouvé que par une assemblée générale ultérieure : indiquez l'assemblée" };
      }
      const rejection = await prisma.coproBudgetDecision.findFirst({
        where: { budgetId: budget.id, decision: "REJECTED" },
        orderBy: { decidedAt: "desc" },
        select: { decidedAt: true, assembly: { select: { id: true, date: true } } },
      });
      const reference = rejection?.assembly?.date ?? rejection?.decidedAt ?? null;
      if (rejection?.assembly?.id === assembly.id || (reference && assembly.date.getTime() <= reference.getTime())) {
        return { success: false, error: "Un budget rejeté ne peut être réapprouvé que par une assemblée générale tenue après le rejet" };
      }
    }

    const now = new Date();
    const recorded = await prisma.$transaction(async (tx) => {
      const updated = await tx.coproBudget.updateMany({
        // Statut lu ci-dessus : une décision concurrente fait échouer celle-ci.
        where: { id: budget.id, status: budget.status },
        data: decision === "APPROVED"
          ? { status: "APPROVED", approvedAt: now, approvedByAssemblyId: assemblyId ?? null }
          : { status: decision },
      });
      if (updated.count === 0) return false;
      await tx.coproBudgetDecision.create({
        data: {
          budgetId: budget.id,
          decision,
          decidedAt: now,
          assemblyId: assemblyId ?? null,
          decidedById: context.userId,
        },
      });
      return true;
    });
    if (!recorded) {
      // Course perdue : une autre décision vient d'être enregistrée.
      const current = await prisma.coproBudget.findFirst({ where: { id: budget.id }, select: { status: true } });
      return {
        success: false,
        error: current?.status === decision
          ? refusedTransitionMessage(decision, current.status)
          : "Le budget a été modifié entre-temps : rechargez la page",
      };
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "CoproBudget",
      entityId: budgetId,
      details: { decision, assemblyId: assemblyId ?? null },
    });

    revalidatePath("/copropriete");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error(`[budgetDecision:${decision}]`, error);
    return { success: false, error: DECISION_LABELS[decision].error };
  }
}

/** Soumet un budget brouillon au vote (rôle gestionnaire). */
export async function submitBudget(societyId: string, budgetId: string): Promise<ActionResult<void>> {
  return recordBudgetDecision(societyId, budgetId, "SUBMITTED", undefined);
}

/** Approuve un budget (A586 : une seule approbation, décision conservée). */
export async function approveBudget(
  societyId: string,
  budgetId: string,
  assemblyId?: string
): Promise<ActionResult<void>> {
  return recordBudgetDecision(societyId, budgetId, "APPROVED", assemblyId);
}

/** Rejette un budget brouillon ou soumis ; il pourra être réapprouvé par une assemblée ultérieure. */
export async function rejectBudget(
  societyId: string,
  budgetId: string,
  assemblyId?: string
): Promise<ActionResult<void>> {
  return recordBudgetDecision(societyId, budgetId, "REJECTED", assemblyId);
}

/* ─── Assemblées Générales ──────────────────────────────────────────── */

export async function createAssembly(
  societyId: string,
  input: CreateAssemblyInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = createAssemblySchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    if (!(await findCoproprieteInSociety(parsed.data.coproprieteId, societyId))) {
      return { success: false, error: "Copropriété introuvable" };
    }

    const assembly = await prisma.coproAssembly.create({
      data: { ...parsed.data, date: new Date(parsed.data.date) },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "CoproAssembly",
      entityId: assembly.id,
    });

    revalidatePath("/copropriete");
    return { success: true, data: { id: assembly.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createAssembly]", error);
    return { success: false, error: "Erreur lors de la création de l'AG" };
  }
}

export async function updateAssembly(
  societyId: string,
  input: UpdateAssemblyInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = updateAssemblySchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const { id, ...data } = parsed.data;
    const existing = await findAssemblyInSociety(id, societyId);
    if (!existing) return { success: false, error: "Assemblée générale introuvable" };
    if (data.coproprieteId && data.coproprieteId !== existing.coproprieteId) {
      return { success: false, error: "L'assemblée générale ne peut pas changer de copropriété" };
    }

    const updateData = data.date ? { ...data, date: new Date(data.date) } : data;
    await prisma.coproAssembly.update({ where: { id: existing.id }, data: updateData });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "CoproAssembly",
      entityId: id,
    });

    revalidatePath("/copropriete");
    return { success: true, data: { id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateAssembly]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

/**
 * « Marquer comme tenue » (administrateur) : passe l'assemblée au statut
 * terminée (`COMPLETED`). Refusé pour une assemblée annulée, déjà terminée,
 * dont le jour (Paris) n'est pas encore arrivé, ou dont une résolution reste
 * ouverte (`PENDING`, comptée dans la transaction de l'écriture). Écriture conditionnée au statut :
 * deux demandes simultanées n'en enregistrent qu'une. Comme toute assemblée
 * terminée, ses votes ne peuvent plus être modifiés.
 */
export async function markAssemblyHeld(societyId: string, assemblyId: string): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "write" });
    const assembly = await findAssemblyInSociety(assemblyId, societyId);
    if (!assembly) return { success: false, error: "Assemblée générale introuvable" };
    if (assembly.status === "CANCELLED") return { success: false, error: "L'assemblée générale est annulée : elle ne peut pas être marquée comme tenue" };
    if (assembly.status === "COMPLETED") return { success: false, error: "L'assemblée générale est déjà marquée comme tenue" };
    if (startOfAccountingDay(assembly.date).getTime() > Date.now()) {
      return { success: false, error: `L'assemblée générale du ${formatParisDay(assembly.date)} n'a pas encore eu lieu : elle ne peut pas être marquée comme tenue avant ce jour` };
    }
    // Résolutions ouvertes (décision de l'utilisateur du 18/12/2026, « refuser
    // si ouvertes ») : comptées dans la transaction de l'écriture, juste avant.
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CoproAssembly" WHERE "id" = ${assembly.id} FOR UPDATE`;
      const open = await tx.coproResolution.count({ where: { assemblyId: assembly.id, status: "PENDING" } });
      if (open > 0) return { open, count: 0 };
      const updated = await tx.coproAssembly.updateMany({
        where: { id: assembly.id, status: assembly.status },
        data: { status: "COMPLETED" },
      });
      return { open: 0, count: updated.count };
    });
    if (outcome.open > 0) {
      return {
        success: false,
        error: outcome.open === 1
          ? "Une résolution de cette assemblée est encore ouverte : clôturez-la (adoptée, rejetée ou ajournée) avant de marquer l'assemblée comme tenue"
          : `${outcome.open} résolutions de cette assemblée sont encore ouvertes : clôturez-les (adoptées, rejetées ou ajournées) avant de marquer l'assemblée comme tenue`,
      };
    }
    if (outcome.count === 0) {
      // Course perdue : la relecture distingue un marquage simultané d'une autre modification.
      const current = await findAssemblyInSociety(assembly.id, societyId);
      if (current?.status === "COMPLETED") return { success: false, error: "L'assemblée générale est déjà marquée comme tenue" };
      return { success: false, error: "L'assemblée générale a été modifiée entre-temps : rechargez la page" };
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "CoproAssembly",
      entityId: assembly.id,
      details: { status: "COMPLETED" },
    });
    revalidatePath("/copropriete");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[markAssemblyHeld]", error);
    return { success: false, error: "Erreur lors de la mise à jour de l'assemblée générale" };
  }
}

/* ─── Résolutions & Votes ───────────────────────────────────────────── */

/**
 * Vote figé (A122, audit Codex) : une résolution adoptée, rejetée ou ajournée
 * n'est plus ouverte au vote, ni une résolution d'une assemblée terminée ou
 * annulée. Avant le correctif, un vote modifié après la clôture (600 voix pour
 * devenues 600 contre) laissait la résolution « Adoptée ».
 */
function voteClosedMessage(resolutionStatus: string, assemblyStatus: string): string | null {
  if (assemblyStatus === "COMPLETED") {
    return "L'assemblée générale est clôturée : les votes ne peuvent plus être modifiés";
  }
  if (assemblyStatus === "CANCELLED") {
    return "L'assemblée générale est annulée : aucun vote ne peut être enregistré";
  }
  if (resolutionStatus === "ADOPTED") {
    return "La résolution est adoptée et close : les votes ne peuvent plus être modifiés";
  }
  if (resolutionStatus === "REJECTED") {
    return "La résolution est rejetée et close : les votes ne peuvent plus être modifiés";
  }
  if (resolutionStatus !== "PENDING") {
    return "La résolution est close : les votes ne peuvent plus être modifiés";
  }
  return null;
}

class VoteClosedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoteClosedError";
  }
}

export async function createResolution(
  societyId: string,
  input: CreateResolutionInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = createResolutionSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const resolution = await prisma.$transaction(async (tx) => {
      const { assemblyId } = parsed.data;
      await tx.$queryRaw`SELECT a."id" FROM "CoproAssembly" a
        JOIN "Copropriete" c ON c."id" = a."coproprieteId"
        WHERE a."id" = ${assemblyId} AND c."societyId" = ${societyId} FOR UPDATE OF a`;
      const assembly = await tx.coproAssembly.findFirst({
        where: { id: assemblyId, copropriete: { societyId } },
        select: { status: true },
      });
      if (!assembly) return null;
      if (assembly.status === "COMPLETED" || assembly.status === "CANCELLED") return false;
      return tx.coproResolution.create({ data: parsed.data });
    });
    if (resolution === null) return { success: false, error: "Assemblée générale introuvable" };
    if (!resolution) return { success: false, error: "Assemblée clôturée ou annulée" };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "CoproResolution",
      entityId: resolution.id,
    });

    revalidatePath("/copropriete");
    return { success: true, data: { id: resolution.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createResolution]", error);
    return { success: false, error: "Erreur lors de la création de la résolution" };
  }
}

export async function recordVote(
  societyId: string,
  input: RecordVoteInput
): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = recordVoteSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    // La résolution et le lot doivent appartenir à la société et à la même
    // copropriété (un lot ne vote que dans les AG de sa copropriété).
    const [resolution, lot] = await Promise.all([
      prisma.coproResolution.findFirst({
        where: {
          id: parsed.data.resolutionId,
          assembly: { copropriete: { societyId } },
        },
        select: { id: true, assembly: { select: { coproprieteId: true } } },
      }),
      findCoproLotInSociety(parsed.data.lotId, societyId),
    ]);
    if (!resolution) return { success: false, error: "Résolution introuvable" };
    if (!lot || lot.coproprieteId !== resolution.assembly.coproprieteId) {
      return { success: false, error: "Lot introuvable" };
    }

    const vote = await prisma.$transaction(async (tx) => {
      // Verrou de la résolution : un vote et la clôture de la résolution ne
      // s'entrelacent plus. L'état est relu SOUS le verrou (A122).
      await tx.$queryRaw`SELECT "id" FROM "CoproResolution" WHERE "id" = ${resolution.id} FOR UPDATE`;
      const current = await tx.coproResolution.findFirst({
        where: { id: resolution.id },
        select: { status: true, assembly: { select: { status: true } } },
      });
      const closedMessage = current ? voteClosedMessage(current.status, current.assembly.status) : null;
      if (closedMessage) throw new VoteClosedError(closedMessage);

      // Upsert : le vote existant du lot sur cette résolution est remplacé.
      const saved = await tx.coproVote.upsert({
        where: {
          resolutionId_lotId: {
            resolutionId: parsed.data.resolutionId,
            lotId: parsed.data.lotId,
          },
        },
        create: parsed.data,
        update: {
          vote: parsed.data.vote,
          proxy: parsed.data.proxy,
          proxyName: parsed.data.proxyName,
        },
      });

      // Décompte recalculé après chaque vote, tant que la résolution est ouverte.
      const votes = await tx.coproVote.findMany({
        where: { resolutionId: parsed.data.resolutionId },
        include: { lot: { select: { tantiemes: true } } },
      });

      let votesFor = 0;
      let votesAgainst = 0;
      let abstentions = 0;
      for (const v of votes) {
        if (v.vote === "POUR") votesFor += v.lot.tantiemes;
        else if (v.vote === "CONTRE") votesAgainst += v.lot.tantiemes;
        else abstentions += v.lot.tantiemes;
      }

      await tx.coproResolution.update({
        where: { id: parsed.data.resolutionId },
        data: { votesFor, votesAgainst, abstentions },
      });
      return saved;
    });

    revalidatePath("/copropriete");
    return { success: true, data: { id: vote.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof VoteClosedError) return { success: false, error: error.message };
    console.error("[recordVote]", error);
    return { success: false, error: "Erreur lors de l'enregistrement du vote" };
  }
}

export async function closeResolution(
  societyId: string,
  resolutionId: string
): Promise<ActionResult<{ status: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const resolution = await prisma.coproResolution.findFirst({
      where: { id: resolutionId, assembly: { copropriete: { societyId } } },
      include: {
        assembly: {
          include: { copropriete: { select: { totalTantiemes: true } } },
        },
      },
    });

    if (!resolution) return { success: false, error: "Résolution introuvable" };

    const total = resolution.assembly.copropriete.totalTantiemes;
    // Même verrou que recordVote : la décision se prend sur le décompte à jour,
    // aucun vote ne s'intercale entre la lecture et le changement de statut (A122).
    const status = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CoproResolution" WHERE "id" = ${resolution.id} FOR UPDATE`;
      const current = (await tx.coproResolution.findFirst({
        where: { id: resolution.id },
        select: { majority: true, votesFor: true, votesAgainst: true },
      })) ?? resolution;
      const votesFor = current.votesFor;
      const votesAgainst = current.votesAgainst;

      let adopted = false;
      switch (current.majority) {
        case "SIMPLE":
          adopted = votesFor > votesAgainst;
          break;
        case "ABSOLUE":
          adopted = votesFor > total / 2;
          break;
        case "DOUBLE":
          adopted = votesFor >= (total * 2) / 3;
          break;
        case "UNANIMITE":
          adopted = votesFor === total;
          break;
      }

      const decided = adopted ? "ADOPTED" : "REJECTED";
      await tx.coproResolution.update({
        where: { id: resolution.id },
        data: { status: decided },
      });
      return decided;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "CoproResolution",
      entityId: resolutionId,
    });

    revalidatePath("/copropriete");
    return { success: true, data: { status } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[closeResolution]", error);
    return { success: false, error: "Erreur lors de la clôture" };
  }
}
