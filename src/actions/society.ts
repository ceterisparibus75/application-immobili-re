"use server";

import {
  getOptionalAuthenticatedActionContext,
  requireAuthenticatedActionContext,
} from "@/lib/action-auth";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encryption";
import { ForbiddenError } from "@/lib/permissions";
import { checkSocietyLimit, willSocietyBeBillingExempt } from "@/lib/plan-limits";
import { newSocietySubscriptionData, reserveExemptSocietySlot, reserveOwnedSocietySlot, SocietyQuotaReachedError, BillingChangeInProgressError, EndOfPeriodConfirmationError } from "@/lib/society-subscription";
import { createAuditLog } from "@/lib/audit";
import { checkProprietaireLinkable, isUserSuperAdmin } from "@/lib/proprietaire-access";
import {
  createSocietySchema,
  updateSocietySchema,
  type CreateSocietyInput,
  type UpdateSocietyInput,
} from "@/validations/society";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { ACTIVE_SOCIETY_COOKIE, ACTIVE_SOCIETY_COOKIE_OPTIONS } from "@/lib/active-society-cookie";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { resolveTrialPlan } from "@/lib/trial-plan";
import { defaultNaturalPersonLessor } from "@/lib/lessor-type";

export type ActionResult<T = void> = {
  success: boolean;
  data?: T;
  error?: string;
  /**
   * Avertissement à accepter avant de recommencer l'action avec l'option
   * `acceptEndOfPeriodWarning` (décision « Additionner, prévenir » du 17/12/2026 :
   * geste au-delà de la formule de l'état final). Même texte que `error`.
   */
  confirmationRequired?: string;
};

function isUniqueSiretViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, meta } = error as { code?: string; meta?: { target?: unknown } };
  if (code !== "P2002") return false;
  const target = meta?.target;
  return Array.isArray(target) ? target.includes("siret") : String(target ?? "").includes("siret");
}

export async function createSociety(
  input: CreateSocietyInput,
  options?: { acceptEndOfPeriodWarning?: boolean }
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireAuthenticatedActionContext();

    const parsed = createSocietySchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const data = parsed.data;

    // Rattachement à un Proprietaire : uniquement un Proprietaire de l'appelant
    // (droits de propriétaire, regroupement d'abonnement et exemption de
    // facturation en dépendent).
    if (data.proprietaireId) {
      const linkError = await checkProprietaireLinkable(context.userId, data.proprietaireId);
      if (linkError) return { success: false, error: linkError };
    }

    // Société qui sera exemptée de facturation (groupe mandataire) : décision « Laisser
    // passer » du 16/12/2026 — elle ne compte pas dans le quota et se crée même formule
    // complète. Sinon, quota de sociétés du propriétaire (modèle « un abonnement par
    // propriétaire ») : couverte tout de suite s'il reste une place, refus sinon ; sans
    // abonnement, une seule société à l'essai. Contrôle refait sous verrou dans la transaction.
    const billingExempt = await willSocietyBeBillingExempt(data.proprietaireId);
    if (!billingExempt) {
      const socLimit = await checkSocietyLimit(context.userId);
      if (!socLimit.allowed) return { success: false, error: socLimit.message };
      // Au-delà de la formule de l'état final (« Additionner, prévenir ») : accord requis.
      if (socLimit.endOfPeriodWarning && !options?.acceptEndOfPeriodWarning) {
        return { success: false, error: socLimit.endOfPeriodWarning, confirmationRequired: socLimit.endOfPeriodWarning };
      }
    }

    // Vérifier que le SIRET n'existe pas déjà (si fourni)
    if (data.siret) {
      const existing = await prisma.society.findUnique({
        where: { siret: data.siret },
      });
      if (existing) {
        return { success: false, error: "Ce SIRET est déjà enregistré" };
      }
    }

    // Chiffrer les données bancaires si fournies
    const ibanEncrypted = data.iban ? encrypt(data.iban) : null;
    const bicEncrypted = data.bic ? encrypt(data.bic) : null;

    // Société, affectation du créateur et essai : tout ou rien (audit A263).
    // Sans transaction, un échec de l'affectation laissait une société sans
    // membre ; une nouvelle tentative répondait alors « SIRET déjà enregistré ».
    // Les effets externes (journal, cookie, revalidation) suivent la validation.
    const trialEnd = new Date();
    trialEnd.setDate(trialEnd.getDate() + 14);
    const society = await prisma.$transaction(async (tx) => {
      // Verrou de facturation du propriétaire et contrôle du quota refait dans la
      // transaction (fonction commune avec createPersonalSociety) : deux créations
      // simultanées, ou une création pendant un changement de formule, ne dépassent pas
      // le quota. Le contrôle relu décide de la fiche d'abonnement.
      const slot = billingExempt
        ? await reserveExemptSocietySlot(tx, context.userId)
        : await reserveOwnedSocietySlot(tx, context.userId, checkSocietyLimit);
      // Relu sous le verrou : l'avertissement de fin de période doit avoir été accepté.
      if (slot.endOfPeriodWarning && !options?.acceptEndOfPeriodWarning) {
        throw new EndOfPeriodConfirmationError(slot.endOfPeriodWarning);
      }
      const created = await tx.society.create({
        data: {
          name: data.name,
          legalForm: data.legalForm,
          // Art. 10 (décision du 16/12/2026) : défaut déduit de la forme juridique.
          naturalPersonLessor: data.naturalPersonLessor ?? defaultNaturalPersonLessor(data.legalForm),
          siret: data.siret || null,
          vatNumber: data.vatNumber || null,
          addressLine1: data.addressLine1,
          addressLine2: data.addressLine2 || null,
          city: data.city,
          postalCode: data.postalCode,
          country: data.country,
          taxRegime: data.taxRegime,
          vatRegime: data.vatRegime,
          ibanEncrypted,
          bicEncrypted,
          bankName: data.bankName || null,
          accountantName: data.accountantName || null,
          accountantFirm: data.accountantFirm || null,
          accountantEmail: data.accountantEmail || null,
          accountantPhone: data.accountantPhone || null,
          invoicePrefix: data.invoicePrefix || null,
          legalMentions: data.legalMentions || null,
          phone: data.phone || null,
          shareCapital: data.shareCapital ?? null,
          signatoryName: data.signatoryName || null,
          ownerId: context.userId,
          proprietaireId: data.proprietaireId || null,
        },
      });

      // Assigner le créateur comme ADMIN_SOCIETE
      await tx.userSociety.create({
        data: {
          userId: context.userId,
          societyId: created.id,
          role: "ADMIN_SOCIETE",
        },
      });

      // Fiche d'abonnement de la société — aucun appel Stripe ici. Couverte par
      // l'abonnement du propriétaire s'il reste une place, sinon essai de 14 jours.
      // Essai : plan choisi à l'inscription honoré, consommé une seule fois :
      // lecture + effacement conditionnel dans la même transaction,
      // deux créations concurrentes ne peuvent pas le consommer deux fois.
      // Une société couverte n'ouvre pas d'essai : le plan choisi reste intact.
      const coveredBySubscription = slot.coveredBySubscription === true;
      let trialPlan = resolveTrialPlan(null);
      if (!coveredBySubscription) {
        const creator = await tx.user.findUnique({
          where: { id: context.userId },
          select: { trialPlan: true },
        });
        trialPlan = resolveTrialPlan(creator?.trialPlan);
        if (creator?.trialPlan) {
          const claimed = await tx.user.updateMany({
            where: { id: context.userId, trialPlan: creator.trialPlan },
            data: { trialPlan: null },
          });
          // Déjà consommé par une création concurrente : essai Starter.
          if (claimed.count === 0) trialPlan = "STARTER";
        }
      }
      await tx.subscription.create({
        data: newSocietySubscriptionData(created.id, coveredBySubscription, trialEnd, trialPlan),
      });

      return created;
    });

    await createAuditLog({
      societyId: society.id,
      userId: context.userId,
      action: "CREATE",
      entity: "Society",
      entityId: society.id,
      details: { name: society.name, siret: society.siret ?? undefined },
    });

    // La nouvelle société devient la société active (audit A266) : sans cela,
    // un utilisateur qui en a déjà plusieurs restait sur l'ancienne.
    (await cookies()).set(ACTIVE_SOCIETY_COOKIE, society.id, ACTIVE_SOCIETY_COOKIE_OPTIONS);

    revalidatePath("/", "layout");
    revalidatePath("/societes");
    revalidatePath("/dashboard");
    revalidateSocietyAnalytics(society.id);

    return { success: true, data: { id: society.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof EndOfPeriodConfirmationError) {
      return { success: false, error: error.message, confirmationRequired: error.message };
    }
    if (error instanceof SocietyQuotaReachedError || error instanceof BillingChangeInProgressError) {
      return { success: false, error: error.message };
    }
    // SIRET enregistré entre la vérification et l'écriture (contrainte unique).
    if (isUniqueSiretViolation(error)) {
      return { success: false, error: "Ce SIRET est déjà enregistré" };
    }
    console.error("[createSociety]", error);
    return { success: false, error: "Erreur lors de la création de la société" };
  }
}

export async function updateSociety(
  input: UpdateSocietyInput
): Promise<ActionResult> {
  try {
    const parsed = updateSocietySchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, iban, bic, ...data } = parsed.data;

    const context = await requireSocietyActionContext(id, "ADMIN_SOCIETE");

    // Changement de Proprietaire : réservé au propriétaire actuel de la société
    // (ou SUPER_ADMIN), et seulement vers un Proprietaire de l'appelant. Sinon
    // un ADMIN_SOCIETE pourrait se rendre propriétaire définitif de la société.
    if (data.proprietaireId !== undefined) {
      const current = await prisma.society.findUnique({
        where: { id },
        select: { ownerId: true, proprietaireId: true, proprietaire: { select: { userId: true } } },
      });
      if (current?.proprietaireId !== data.proprietaireId) {
        const currentOwnerId = current?.proprietaire?.userId ?? current?.ownerId ?? null;
        const isOwner = currentOwnerId === context.userId;
        if (!isOwner && !(await isUserSuperAdmin(context.userId))) {
          return {
            success: false,
            error: "Seul le propriétaire de la société peut modifier son rattachement",
          };
        }
        const linkError = await checkProprietaireLinkable(context.userId, data.proprietaireId);
        if (linkError) return { success: false, error: linkError };
      }
    }

    const updateData: Record<string, unknown> = { ...data };

    // Ne chiffrer que si la valeur a changé
    if (iban !== undefined) {
      updateData.ibanEncrypted = iban ? encrypt(iban) : null;
    }
    if (bic !== undefined) {
      updateData.bicEncrypted = bic ? encrypt(bic) : null;
    }
    // Retirer les champs non-Prisma
    delete updateData.iban;
    delete updateData.bic;

    // Nettoyer les chaînes vides en null
    for (const key of Object.keys(updateData)) {
      if (updateData[key] === "") {
        updateData[key] = null;
      }
    }

    await prisma.society.update({
      where: { id },
      data: updateData,
    });

    await createAuditLog({
      societyId: id,
      userId: context.userId,
      action: "UPDATE",
      entity: "Society",
      entityId: id,
      details: { updatedFields: Object.keys(data) },
    });

    revalidatePath("/societes");
    revalidatePath(`/societes/${id}`);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[updateSociety]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function getSocieties() {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return [];

  const memberships = await prisma.userSociety.findMany({
    where: { userId: context.userId },
    include: {
      society: {
        select: {
          id: true,
          name: true,
          legalForm: true,
          siret: true,
          city: true,
          isActive: true,
          logoUrl: true,
          ownerId: true,
          isDemo: true,
        },
      },
    },
    orderBy: { society: { name: "asc" } },
  });

  const membershipIds = new Set(memberships.map((m) => m.societyId));

  // Include societies owned by user but without explicit membership
  const ownedWithoutMembership = await prisma.society.findMany({
    where: { ownerId: context.userId, id: { notIn: Array.from(membershipIds) } },
    select: { id: true, name: true, legalForm: true, siret: true, city: true, isActive: true, logoUrl: true, ownerId: true, isDemo: true },
    orderBy: { name: "asc" },
  });

  const fromMemberships = memberships.map((m) => ({
    ...m.society,
    role: m.role,
  }));

  const fromOwned = ownedWithoutMembership.map((s) => ({
    ...s,
    role: "ADMIN_SOCIETE" as const,
  }));

  return [...fromMemberships, ...fromOwned];
}

export async function getSocietyById(id: string) {
  if (!(await getOptionalSocietyActionContext(id))) return null;

  return prisma.society.findUnique({
    where: { id },
    include: {
      buildings: {
        select: {
          id: true,
          name: true,
          addressLine1: true,
          city: true,
          buildingType: true,
          _count: { select: { lots: true } },
        },
        orderBy: { name: "asc" },
      },
      _count: {
        select: {
          buildings: true,
          leases: true,
          tenants: true,
          invoices: true,
        },
      },
    },
  });
}

export async function deleteSociety(id: string): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(id, "SUPER_ADMIN");

    // Vérifier qu'il n'y a pas de baux actifs
    const activeLeases = await prisma.lease.count({
      where: { societyId: id, status: "EN_COURS" },
    });
    if (activeLeases > 0) {
      return {
        success: false,
        error: `Impossible de supprimer : ${activeLeases} bail(aux) actif(s)`,
      };
    }

    // Soft delete : désactiver plutôt que supprimer. A564 (16/12/2026) : les
    // planifications de rapports de la société sont désactivées dans la même transaction
    // (elles envoyaient encore le PDF à des tiers) ; la tâche send-reports écarte en plus
    // toute société inactive. Aucun écran ne réactive une société ; une planification
    // remise en service rattrape l'échéance manquée de la période en cours et saute les
    // périodes antérieures (`updateReportSchedule`, `reactivationRunAt`).
    const deactivatedSchedules = await prisma.$transaction(async (tx) => {
      await tx.society.update({
        where: { id },
        data: { isActive: false },
      });
      const schedules = await tx.reportSchedule.updateMany({
        where: { societyId: id, isActive: true },
        data: { isActive: false },
      });
      return schedules.count;
    });

    await createAuditLog({
      societyId: id,
      userId: context.userId,
      action: "DELETE",
      entity: "Society",
      entityId: id,
      details: { reportSchedulesDeactivated: deactivatedSchedules },
    });

    revalidatePath("/societes");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[deleteSociety]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}
