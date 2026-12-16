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
class CandidateEmailMissingError extends Error {}

const ARCHIVED_TENANT_MESSAGE =
  "Cette candidature a déjà été convertie, mais le locataire créé a été archivé : sa fiche n'est plus accessible. Aucun nouveau locataire n'a été créé ; vous pouvez le restaurer depuis la fiche de la candidature, sauf s'il a été anonymisé.";
const MISSING_TENANT_MESSAGE =
  "Cette candidature a déjà été convertie, mais le locataire créé n'est plus accessible. Aucun nouveau locataire n'a été créé.";

/**
 * Candidature déjà convertie : renvoie le locataire créé s'il est toujours
 * accessible (non archivé), sinon un refus explicite (A369) — jamais un lien
 * vers une fiche archivée, jamais de recréation automatique.
 */
async function alreadyConverted(
  societyId: string,
  tenantId: string | null
): Promise<ActionResult<{ tenantId: string; alreadyConverted?: boolean; message?: string }>> {
  if (!tenantId) return { success: false, error: "Cette candidature a déjà été convertie en locataire" };
  const tenant = await prisma.tenant.findFirst({
    where: { id: tenantId, societyId },
    select: { id: true, deletedAt: true },
  });
  // Fiche disparue (ou hors de la société) : libellé distinct de l'archivage.
  if (!tenant) return { success: false, error: MISSING_TENANT_MESSAGE };
  if (tenant.deletedAt) return { success: false, error: ARCHIVED_TENANT_MESSAGE };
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

    // Lecture préalable : existence, conversion déjà faite, courriel présent.
    // Les coordonnées utilisées pour créer les fiches sont RELUES dans la
    // transaction, après la prise de conversion (A367).
    const precheck = await prisma.candidate.findFirst({
      where: { id: candidateId, societyId },
      select: { id: true, email: true, convertedAt: true, convertedTenantId: true },
    });

    if (!precheck) return { success: false, error: "Candidature introuvable" };
    if (precheck.convertedAt) return alreadyConverted(societyId, precheck.convertedTenantId);
    if (!precheck.email?.trim()) return { success: false, error: MISSING_EMAIL_MESSAGE };

    let outcome: ConversionOutcome;
    try {
      outcome = await prisma.$transaction(async (tx): Promise<ConversionOutcome> => {
        // 1. Prise de la conversion : une seule requête peut faire passer
        //    convertedAt de nul à renseigné (la seconde attend le verrou de
        //    ligne puis ne trouve plus de ligne à modifier). La ligne reste
        //    verrouillée jusqu'à la fin de la transaction : une modification
        //    des coordonnées lancée après attend la fin de la conversion.
        const claimed = await tx.candidate.updateMany({
          where: { id: precheck.id, societyId, convertedAt: null },
          data: { convertedAt: new Date(), status: "ACCEPTED" },
        });
        if (claimed.count !== 1) return { kind: "already" };

        // 2. A367 : relecture sous verrou — une correction validée avant la
        //    prise (même après la lecture préalable) est prise en compte.
        const candidate = await tx.candidate.findFirst({
          where: { id: precheck.id, societyId },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            company: true,
            score: true,
            source: true,
            monthlyIncome: true,
            guarantorName: true,
            notes: true,
          },
        });
        const email = candidate?.email?.trim();
        if (!candidate || !email) throw new CandidateEmailMissingError();
        const fullName = `${candidate.firstName} ${candidate.lastName}`.trim();

        // 3. A368 : sérialisation par société + courriel normalisé, puis
        //    recherche d'un locataire existant (casse ignorée) : refus, la
        //    transaction annule la prise de conversion.
        //    Clé « candidate-conversion:<société>:<courriel> » mise en
        //    minuscules PAR POSTGRESQL (lower), même règle de casse que la
        //    recherche ILIKE qui suit : en JS, toLowerCase diffère pour le sigma
        //    final grec (« ΣΑΣ » → « σας », PostgreSQL → « σασ »), deux courriels
        //    égaux pour ILIKE obtenaient deux verrous distincts.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('candidate-conversion:' || ${societyId}::text || ':' || lower(${email}::text)))`;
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

        await tx.contact.create({
          data: {
            societyId,
            tenantId: createdTenant.id,
            contactType: "LOCATAIRE",
            name: fullName,
            company: candidate.company,
            email,
            phone: candidate.phone,
            notes: "Créé depuis une candidature",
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
      if (error instanceof CandidateEmailMissingError) {
        return { success: false, error: MISSING_EMAIL_MESSAGE };
      }
      throw error;
    }

    if (outcome.kind === "already") {
      const winner = await prisma.candidate.findFirst({
        where: { id: precheck.id, societyId },
        select: { convertedTenantId: true },
      });
      return alreadyConverted(societyId, winner?.convertedTenantId ?? null);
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
      entityId: precheck.id,
    });

    revalidatePath("/candidatures");
    revalidatePath(`/candidatures/${precheck.id}`);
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
