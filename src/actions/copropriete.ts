"use server";

import { prisma } from "@/lib/prisma";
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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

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
    select: { id: true, coproprieteId: true },
  });
}

async function findAssemblyInSociety(assemblyId: string, societyId: string) {
  return prisma.coproAssembly.findFirst({
    where: { id: assemblyId, copropriete: { societyId } },
    select: { id: true, coproprieteId: true },
  });
}

/* ─── Lots de copropriété ───────────────────────────────────────────── */

export async function createCoproLot(
  societyId: string,
  input: CreateCoproLotInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
 * Statuts depuis lesquels un budget peut être approuvé (A586). Un budget déjà
 * approuvé ou rejeté n'est pas réécrit : aucune révision n'est modélisée.
 */
const APPROVABLE_BUDGET_STATUSES = ["DRAFT", "SUBMITTED"] as const;

export async function approveBudget(
  societyId: string,
  budgetId: string,
  assemblyId?: string
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const budget = await findCoproBudgetInSociety(budgetId, societyId);
    if (!budget) return { success: false, error: "Budget introuvable" };

    if (assemblyId) {
      const assembly = await findAssemblyInSociety(assemblyId, societyId);
      if (!assembly || assembly.coproprieteId !== budget.coproprieteId) {
        return { success: false, error: "Assemblée générale introuvable" };
      }
    }

    // A586 (17/12/2026) : seule une approbation initiale est enregistrée. Écriture
    // conditionnée au statut (une seule ligne, atomique) : une seconde demande,
    // même simultanée, ne remplace ni l'assemblée ni la date de la décision.
    const approved = await prisma.coproBudget.updateMany({
      where: { id: budget.id, status: { in: [...APPROVABLE_BUDGET_STATUSES] } },
      data: {
        status: "APPROVED",
        approvedAt: new Date(),
        approvedByAssemblyId: assemblyId,
      },
    });
    if (approved.count === 0) {
      const current = await prisma.coproBudget.findFirst({ where: { id: budget.id }, select: { status: true } });
      return {
        success: false,
        error: current?.status === "APPROVED"
          ? "Ce budget est déjà approuvé : la décision initiale (assemblée et date) est conservée"
          : "Ce budget ne peut pas être approuvé dans son état actuel",
      };
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "CoproBudget",
      entityId: budgetId,
    });

    revalidatePath("/copropriete");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[approveBudget]", error);
    return { success: false, error: "Erreur lors de l'approbation" };
  }
}

/* ─── Assemblées Générales ──────────────────────────────────────────── */

export async function createAssembly(
  societyId: string,
  input: CreateAssemblyInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = createResolutionSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    if (!(await findAssemblyInSociety(parsed.data.assemblyId, societyId))) {
      return { success: false, error: "Assemblée générale introuvable" };
    }

    const resolution = await prisma.coproResolution.create({ data: parsed.data });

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
    await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
