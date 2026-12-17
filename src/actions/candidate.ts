"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { checkSubscriptionActive } from "@/lib/plan-limits";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  createCandidateSchema,
  updateCandidateSchema,
  createPipelineSchema,
  addActivitySchema,
  type CreateCandidateInput,
  type UpdateCandidateInput,
  type CreatePipelineInput,
  type AddActivityInput,
} from "@/validations/candidate";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { escapeLikeWildcards } from "@/lib/prisma-like";
import { contactDataFromTenant } from "@/lib/tenant-contact-sync";

function candidateRiskIndicator(score?: number | null): "VERT" | "ORANGE" | "ROUGE" {
  if (score === null || score === undefined) return "VERT";
  if (score < 40) return "ROUGE";
  if (score < 70) return "ORANGE";
  return "VERT";
}

function candidateTenantNotes(candidate: {
  notes?: string | null;
  source?: string | null;
  monthlyIncome?: number | null;
  guarantorName?: string | null;
}) {
  const details = [
    candidate.source ? `Source candidature : ${candidate.source}` : null,
    candidate.monthlyIncome ? `Revenus déclarés : ${candidate.monthlyIncome.toLocaleString("fr-FR")} €/mois` : null,
    candidate.guarantorName ? `Garant : ${candidate.guarantorName}` : null,
    candidate.notes ? `Notes candidature : ${candidate.notes}` : null,
  ].filter(Boolean);

  return details.length > 0 ? details.join("\n") : null;
}

// Le pipeline et le lot visé doivent appartenir à la société de l'action.
async function candidateReferencesError(
  societyId: string,
  refs: { pipelineId?: string | null; lotId?: string | null }
): Promise<string | null> {
  if (refs.pipelineId) {
    const pipeline = await prisma.candidatePipeline.findFirst({
      where: { id: refs.pipelineId, societyId },
      select: { id: true },
    });
    if (!pipeline) return "Pipeline introuvable";
  }
  if (refs.lotId) {
    const lot = await prisma.lot.findFirst({
      where: { id: refs.lotId, building: { societyId } },
      select: { id: true },
    });
    if (!lot) return "Lot introuvable";
  }
  return null;
}

/** Champ texte facultatif : chaîne vide → null (un courriel vide n'est pas un courriel). */
function emptyToNull(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

const MISSING_EMAIL_MESSAGE =
  "Le courriel du candidat est nécessaire pour créer le locataire : complétez-le avec « Modifier les coordonnées », puis relancez la conversion.";

/* ─── Pipeline ──────────────────────────────────────────────────────── */

export async function createPipeline(
  societyId: string,
  input: CreatePipelineInput
): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = createPipelineSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const pipeline = await prisma.candidatePipeline.create({
      data: { societyId, ...parsed.data },
    });

    revalidatePath("/candidatures");
    return { success: true, data: { id: pipeline.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createPipeline]", error);
    return { success: false, error: "Erreur lors de la création" };
  }
}

/* ─── Candidate CRUD ────────────────────────────────────────────────── */

export async function createCandidate(
  societyId: string,
  input: CreateCandidateInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = createCandidateSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const refsError = await candidateReferencesError(societyId, parsed.data);
    if (refsError) return { success: false, error: refsError };

    const data = {
      ...parsed.data,
      email: emptyToNull(parsed.data.email),
      phone: emptyToNull(parsed.data.phone),
      desiredMoveIn: parsed.data.desiredMoveIn ? new Date(parsed.data.desiredMoveIn) : undefined,
    };

    // Candidature et historique dans la même transaction : un échec de
    // l'historique annule la création (un nouvel essai ne crée pas de doublon).
    const candidate = await prisma.$transaction(async (tx) => {
      const created = await tx.candidate.create({
        data: { societyId, ...data },
        select: { id: true },
      });
      await tx.candidateActivity.create({
        data: {
          candidateId: created.id,
          type: "STATUS_CHANGE",
          content: "Candidature créée",
          userId: context.userId,
        },
      });
      return created;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Candidate",
      entityId: candidate.id,
    });

    revalidatePath("/candidatures");
    return { success: true, data: { id: candidate.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createCandidate]", error);
    return { success: false, error: "Erreur lors de la création" };
  }
}

export async function updateCandidate(
  societyId: string,
  input: UpdateCandidateInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = updateCandidateSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const { id, ...data } = parsed.data;
    const updateData = {
      ...data,
      email: emptyToNull(data.email),
      phone: emptyToNull(data.phone),
      desiredMoveIn: data.desiredMoveIn ? new Date(data.desiredMoveIn) : undefined,
    };

    // La candidature doit appartenir à la société avant toute écriture
    // (y compris l'activité de changement de statut).
    const current = await prisma.candidate.findFirst({
      where: { id, societyId },
      select: { id: true, status: true },
    });
    if (!current) return { success: false, error: "Candidature introuvable" };

    const refsError = await candidateReferencesError(societyId, data);
    if (refsError) return { success: false, error: refsError };

    // Mise à jour et historique dans la même transaction.
    await prisma.$transaction(async (tx) => {
      await tx.candidate.update({ where: { id, societyId }, data: updateData });
      if (data.status && current.status !== data.status) {
        await tx.candidateActivity.create({
          data: {
            candidateId: id,
            type: "STATUS_CHANGE",
            content: `Statut changé : ${current.status} → ${data.status}`,
            userId: context.userId,
          },
        });
      }
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Candidate",
      entityId: id,
    });

    revalidatePath("/candidatures");
    return { success: true, data: { id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateCandidate]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function deleteCandidate(
  societyId: string,
  candidateId: string
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    await prisma.candidate.delete({ where: { id: candidateId, societyId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Candidate",
      entityId: candidateId,
    });

    revalidatePath("/candidatures");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteCandidate]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

type ConversionOutcome = { kind: "created"; tenantId: string } | { kind: "already" };

class TenantEmailTakenError extends Error {}

function alreadyConverted(
  tenantId: string | null
): ActionResult<{ tenantId: string; alreadyConverted?: boolean; message?: string }> {
  if (!tenantId) return { success: false, error: "Cette candidature a déjà été convertie en locataire" };
  return {
    success: true,
    data: {
      tenantId,
      alreadyConverted: true,
      message: "Cette candidature a déjà été convertie : ouverture du locataire existant.",
    },
  };
}

export async function convertCandidateToTenant(
  societyId: string,
  candidateId: string
): Promise<ActionResult<{ tenantId: string; alreadyConverted?: boolean; message?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const subscription = await checkSubscriptionActive(societyId);
    if (!subscription.active) {
      return {
        success: false,
        error: subscription.message ?? "Abonnement inactif. Souscrivez un plan pour continuer.",
      };
    }

    const candidate = await prisma.candidate.findFirst({
      where: { id: candidateId, societyId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        company: true,
        status: true,
        score: true,
        source: true,
        monthlyIncome: true,
        guarantorName: true,
        notes: true,
        convertedAt: true,
        convertedTenantId: true,
      },
    });

    if (!candidate) return { success: false, error: "Candidature introuvable" };
    if (candidate.convertedAt) return alreadyConverted(candidate.convertedTenantId);
    const email = candidate.email?.trim();
    if (!email) return { success: false, error: MISSING_EMAIL_MESSAGE };

    const fullName = `${candidate.firstName} ${candidate.lastName}`.trim();
    let outcome: ConversionOutcome;
    try {
      outcome = await prisma.$transaction(async (tx): Promise<ConversionOutcome> => {
        // 1. Prise de la conversion : une seule requête peut faire passer
        //    convertedAt de nul à renseigné (la seconde attend le verrou de
        //    ligne puis ne trouve plus de ligne à modifier).
        const claimed = await tx.candidate.updateMany({
          where: { id: candidate.id, societyId, convertedAt: null },
          data: { convertedAt: new Date(), status: "ACCEPTED" },
        });
        if (claimed.count !== 1) return { kind: "already" };

        // 2. Locataire existant avec ce courriel (casse ignorée) : refus,
        //    la transaction annule la prise de conversion.
        const existingTenant = await tx.tenant.findFirst({
          where: { societyId, deletedAt: null, email: { equals: escapeLikeWildcards(email), mode: "insensitive" } },
          select: { id: true },
        });
        if (existingTenant) throw new TenantEmailTakenError();

        const createdTenant = await tx.tenant.create({
          data: {
            societyId,
            entityType: "PERSONNE_PHYSIQUE",
            firstName: candidate.firstName,
            lastName: candidate.lastName,
            email,
            phone: candidate.phone,
            riskIndicator: candidateRiskIndicator(candidate.score),
            notes: candidateTenantNotes(candidate),
          },
          select: { id: true },
        });

        // Fiche d'annuaire = valeurs du locataire (règle unique
        // contactDataFromTenant, revue R17 I3) : le locataire est une personne
        // physique, la société déclarée dans la candidature va dans les notes
        // (elle divergeait du locataire et bloquait la synchronisation).
        await tx.contact.create({
          data: {
            societyId,
            tenantId: createdTenant.id,
            ...contactDataFromTenant({
              entityType: "PERSONNE_PHYSIQUE",
              firstName: candidate.firstName,
              lastName: candidate.lastName,
              email,
              phone: candidate.phone,
            }),
            notes: candidate.company?.trim()
              ? `Créé depuis une candidature (société indiquée : ${candidate.company.trim()})`
              : "Créé depuis une candidature",
          },
        });

        await tx.candidate.update({
          where: { id: candidate.id },
          data: { convertedTenantId: createdTenant.id },
        });

        await tx.candidateActivity.create({
          data: {
            candidateId: candidate.id,
            type: "STATUS_CHANGE",
            content: `Candidature convertie en locataire : ${fullName}`,
            userId: context.userId,
          },
        });

        return { kind: "created", tenantId: createdTenant.id };
      });
    } catch (error) {
      if (error instanceof TenantEmailTakenError) {
        return { success: false, error: "Un locataire existe déjà avec ce courriel" };
      }
      throw error;
    }

    if (outcome.kind === "already") {
      const winner = await prisma.candidate.findFirst({
        where: { id: candidate.id, societyId },
        select: { convertedTenantId: true },
      });
      return alreadyConverted(winner?.convertedTenantId ?? null);
    }
    const tenant = { id: outcome.tenantId };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Tenant",
      entityId: tenant.id,
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Candidate",
      entityId: candidate.id,
    });

    revalidatePath("/candidatures");
    revalidatePath(`/candidatures/${candidate.id}`);
    revalidatePath("/locataires");
    revalidatePath("/location/mise-en-location");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { tenantId: tenant.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[convertCandidateToTenant]", error);
    return { success: false, error: "Erreur lors de la conversion" };
  }
}

/* ─── Activity ──────────────────────────────────────────────────────── */

export async function addActivity(
  societyId: string,
  input: AddActivityInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = addActivitySchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const candidate = await prisma.candidate.findFirst({
      where: { id: parsed.data.candidateId, societyId },
      select: { id: true },
    });
    if (!candidate) return { success: false, error: "Candidature introuvable" };

    const activity = await prisma.candidateActivity.create({
      data: { ...parsed.data, userId: context.userId },
    });

    revalidatePath("/candidatures");
    return { success: true, data: { id: activity.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[addActivity]", error);
    return { success: false, error: "Erreur lors de l'ajout" };
  }
}
