"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import type { Prisma } from "@/generated/prisma/client";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  validateRevisionSchema,
  rejectRevisionSchema,
  renounceRevisionSchema,
  recalculateRevisionSchema,
  createManualRevisionSchema,
  markRevisionNotifiedSchema,
  type CreateManualRevisionInput,
  type MarkRevisionNotifiedInput,
} from "@/validations/rent-revision";
import { rotateRentStepsForRevision } from "@/actions/rent-revision-shared";
import {
  checkRevisionValidation,
  computeRevisionProposal,
  computeValidatedEffectiveDate,
  DPE_FREEZE_REFUSAL_MESSAGE,
  formatIndexQuarter,
  isDpeFreezeApplicable,
  isEffectWithoutDemand,
  isEmailNotificationADemand,
  notificationAfterEffectError,
  resolveDpeClass,
  resolveIndexationRegime,
  startOfDay,
  type RevisionProposal,
} from "@/lib/rent-revision-proposal";
import {
  buildRevisionProposalContext,
  loadLeaseRevisionProposal,
  proposalToRevisionData,
  renewalDatesOf,
} from "@/lib/rent-revision-loader";
import {
  buildRevisionLetterDataWithLogo,
  fileRevisionLetterDocument,
  loadRevisionLetterRecord,
  removeRevisionLetterFile,
  revisionLetterStoragePrefix,
  uploadRevisionLetter,
  type RevisionLetterRecord,
} from "@/lib/revision-letter-server";
import {
  RECORD_CANDIDATE_STATUSES,
  REVISION_SEND_RESERVATION_SUBJECT,
  computeRevisionRecordGap,
  revisionSendReservationRefusal,
  type RevisionProofForRecord,
} from "@/lib/revision-notification-record";
import { isDatedDemandCase } from "@/lib/revision-dated-demand";
import {
  applyDatedDemand,
  datedDemandInvoices,
  prepareDatedDemand,
  type DatedDemandPlan,
} from "@/lib/revision-dated-demand-server";
import { consumeEmailQuota } from "@/lib/email-quota";
import { formatDateFr } from "@/lib/paris-date";
import { revisionLetterEffect } from "@/lib/revision-letter";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";


/** Conflit détecté dans la transaction (double validation, loyer modifié). */
class RevisionConflictError extends Error {}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

function handleActionError(error: unknown, label: string, fallback: string): { success: false; error: string } {
  if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
  if (error instanceof ForbiddenError) return { success: false, error: error.message };
  if (error instanceof RevisionConflictError) return { success: false, error: error.message };
  console.error(`[${label}]`, error);
  return { success: false, error: fallback };
}

function revalidateRevisionPaths(societyId: string, leaseId: string) {
  revalidatePath("/baux");
  revalidatePath(`/baux/${leaseId}`);
  revalidatePath("/baux/revisions");
  revalidateSocietyAnalytics(societyId);
}

/** Trimestre du nouvel indice : champs structurés, sinon formule "[T3 2025]". */
function resolveNewBaseIndexQuarter(revision: {
  referenceQuarter: number | null;
  referenceYear: number | null;
  formula: string | null;
}): string | null {
  if (revision.referenceQuarter && revision.referenceYear) {
    return formatIndexQuarter(revision.referenceQuarter, revision.referenceYear);
  }
  return revision.formula?.match(/\[(T[1-4] \d{4})\]/)?.[1] ?? null;
}

// ── Validation ────────────────────────────────────────────────────────────

export async function validateRevision(
  societyId: string,
  revisionId: string
): Promise<ActionResult<{ newRentHT: number; effectiveDate: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = validateRevisionSchema.safeParse({ revisionId });
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const revision = await prisma.rentRevision.findFirst({
      where: { id: revisionId, lease: { societyId } },
      include: {
        lease: {
          include: {
            // Classe DPE (gel F/G, A440) : même lecture que le moteur (lot, sinon diagnostic).
            // Renouvellements et code postal : date du contrat en cours (gel DPE).
            amendments: {
              where: { amendmentType: "RENOUVELLEMENT" },
              select: { amendmentType: true, effectiveDate: true },
            },
            // Durée des reconductions d'un bail vide : 3 ou 6 ans selon le bailleur (art. 10).
            society: { select: { naturalPersonLessor: true } },
            lot: {
              select: {
                dpeClass: true,
                building: {
                  select: {
                    postalCode: true,
                    diagnostics: {
                      where: { type: { contains: "DPE", mode: "insensitive" } },
                      orderBy: { performedAt: "desc" },
                      take: 5,
                      select: { type: true, performedAt: true, result: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!revision) return { success: false, error: "Révision introuvable" };
    if (revision.status === "VALIDEE") return { success: false, error: "Cette révision est déjà validée" };

    // I2 : statut, bail en cours, loyer inchangé depuis la proposition.
    const blocked = checkRevisionValidation(revision, revision.lease);
    if (blocked) return { success: false, error: blocked.message };

    const now = new Date();
    const regime = resolveIndexationRegime(revision.lease);
    // I4 : habitation / triennale → jamais d'effet antérieur à la demande.
    const effectiveDate = computeValidatedEffectiveDate({
      regime,
      scheduledDate: revision.scheduledDate,
      proposedEffectiveDate: revision.effectiveDate,
      notifiedAt: revision.notifiedAt,
      validationDate: now,
    });
    // Gel DPE (A440, décision du 16/12/2026) : une proposition qui AUGMENTE le loyer d'un
    // logement F/G est refusée si le gel s'applique à sa date d'effet (règle unique
    // `isDpeFreezeApplicable`, celle du moteur et du simulateur : contrat en cours conclu,
    // renouvelé ou reconduit à partir du 24/08/2022, ou après le 01/07/2024 outre-mer ;
    // art. 17-1, III et 25-9 de la loi du 6 juillet 1989, art. 159, IV de la loi du 22 août 2021). Seul chemin qui valide une
    // hausse : la validation groupée passe par cette action, le cron et la préparation
    // manuelle ne valident d'office que des révisions sans changement de loyer.
    const dpeClass = resolveDpeClass(revision.lease.lot?.dpeClass, revision.lease.lot?.building?.diagnostics ?? []).dpeClass;
    const freezeInput = {
      regime,
      leaseType: revision.lease.leaseType,
      dpeClass,
      startDate: revision.lease.startDate,
      endDate: revision.lease.endDate,
      durationMonths: revision.lease.durationMonths,
      renewalDates: renewalDatesOf(revision.lease.amendments),
      postalCode: revision.lease.lot?.building?.postalCode ?? null,
      naturalPersonLessor: revision.lease.society?.naturalPersonLessor ?? null,
    };
    if (revision.newRentHT - revision.previousRentHT > 0.005 && isDpeFreezeApplicable(freezeInput, effectiveDate)) {
      return { success: false, error: DPE_FREEZE_REFUSAL_MESSAGE };
    }
    const isFixedRate = revision.indexType === "POURCENTAGE_FIXE";
    const newBaseIndexQuarter = isFixedRate ? null : resolveNewBaseIndexQuarter(revision);
    const revisionLabel = `Révision du ${effectiveDate.toLocaleDateString("fr-FR")}`;

    await prisma.$transaction(async (tx) => {
      // Validation atomique : une seule transition PROPOSEE → VALIDEE.
      const claimed = await tx.rentRevision.updateMany({
        where: { id: revisionId, status: "PROPOSEE" },
        data: {
          status: "VALIDEE",
          isValidated: true,
          validatedAt: now,
          validatedBy: context.userId,
          effectiveDate,
        },
      });
      if (claimed.count !== 1) throw new RevisionConflictError("Cette révision a déjà été traitée");

      // Le loyer ne doit pas avoir changé entre-temps (avenant, double validation).
      const leaseData: Prisma.LeaseUpdateManyMutationInput = { currentRentHT: revision.newRentHT };
      // C3 : taux fixe → l'indice de base du bail n'est jamais écrasé.
      if (!isFixedRate) {
        leaseData.baseIndexValue = revision.newIndexValue;
        if (newBaseIndexQuarter) leaseData.baseIndexQuarter = newBaseIndexQuarter;
      }
      const updated = await tx.lease.updateMany({
        where: { id: revision.leaseId, status: "EN_COURS", currentRentHT: revision.previousRentHT },
        data: leaseData,
      });
      if (updated.count !== 1) {
        throw new RevisionConflictError(
          "Le loyer du bail a changé depuis la proposition : rejetez cette révision et recalculez-la.",
        );
      }

      await rotateRentStepsForRevision(tx, revision.leaseId, effectiveDate, revision.newRentHT, revisionLabel, revision.previousRentHT);
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "RentRevision",
      entityId: revisionId,
      details: {
        action: "validate",
        leaseId: revision.leaseId,
        previousRentHT: revision.previousRentHT,
        newRentHT: revision.newRentHT,
        indexType: revision.indexType,
        baseIndex: revision.baseIndexValue,
        newIndex: revision.newIndexValue,
        scheduledDate: revision.scheduledDate?.toISOString() ?? null,
        proposedEffectiveDate: revision.effectiveDate.toISOString(),
        effectiveDate: effectiveDate.toISOString(),
      },
    });

    revalidateRevisionPaths(societyId, revision.leaseId);
    return { success: true, data: { newRentHT: revision.newRentHT, effectiveDate: effectiveDate.toISOString() } };
  } catch (error) {
    return handleActionError(error, "validateRevision", "Erreur lors de la validation de la révision");
  }
}

// ── Rejet / renonciation (I1) ──────────────────────────────────────────────

async function closePendingRevision(
  societyId: string,
  input: unknown,
  target: "REJETEE" | "RENONCEE",
): Promise<ActionResult<void>> {
  const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
  const schema = target === "REJETEE" ? rejectRevisionSchema : renounceRevisionSchema;
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
  const { revisionId, reason } = parsed.data;

  const revision = await prisma.rentRevision.findFirst({
    where: { id: revisionId, lease: { societyId } },
  });
  if (!revision) return { success: false, error: "Révision introuvable" };
  if (revision.status === "VALIDEE")
    return {
      success: false,
      error: target === "REJETEE" ? "Impossible de rejeter une révision déjà validée" : "Impossible de renoncer à une révision déjà validée",
    };
  if (revision.status !== "PROPOSEE") return { success: false, error: "Cette révision a déjà été traitée" };

  const now = new Date();
  const closed = await prisma.rentRevision.updateMany({
    where: { id: revisionId, status: "PROPOSEE" },
    data: {
      status: target,
      isValidated: false,
      rejectedAt: now,
      rejectedById: context.userId,
      rejectionReason: reason,
    },
  });
  if (closed.count !== 1) return { success: false, error: "Cette révision a déjà été traitée" };

  // I14 : les montants restent sur la révision et sont tracés dans l'audit.
  await createAuditLog({
    societyId,
    userId: context.userId,
    action: "UPDATE",
    entity: "RentRevision",
    entityId: revisionId,
    details: {
      action: target === "REJETEE" ? "reject" : "renounce",
      leaseId: revision.leaseId,
      indexType: revision.indexType,
      scheduledDate: revision.scheduledDate?.toISOString() ?? null,
      effectiveDate: revision.effectiveDate.toISOString(),
      previousRentHT: revision.previousRentHT,
      newRentHT: revision.newRentHT,
      baseIndex: revision.baseIndexValue,
      newIndex: revision.newIndexValue,
      formula: revision.formula,
      reason,
    },
  });

  revalidateRevisionPaths(societyId, revision.leaseId);
  return { success: true };
}

/**
 * Rejette une révision en attente : elle est conservée (statut REJETEE, motif
 * obligatoire, auteur) et son échéance est consommée — le cron ne la
 * reproposera pas.
 */
export async function rejectRevision(
  societyId: string,
  revisionId: string,
  reason: string,
): Promise<ActionResult<void>> {
  try {
    return await closePendingRevision(societyId, { revisionId, reason }, "REJETEE");
  } catch (error) {
    return handleActionError(error, "rejectRevision", "Erreur lors du rejet de la révision");
  }
}

/** Enregistre la renonciation du bailleur à une révision (statut RENONCEE, motif obligatoire). */
export async function renounceRevision(
  societyId: string,
  revisionId: string,
  reason: string,
): Promise<ActionResult<void>> {
  try {
    return await closePendingRevision(societyId, { revisionId, reason }, "RENONCEE");
  } catch (error) {
    return handleActionError(error, "renounceRevision", "Erreur lors de la renonciation à la révision");
  }
}

// ── Création manuelle ──────────────────────────────────────────────────────

async function createRevisionFromProposal(
  tx: Prisma.TransactionClient | typeof prisma,
  proposal: RevisionProposal,
  leaseId: string,
  userId: string,
  effectiveDateOverride?: Date,
): Promise<{ id: string; autoValidated: boolean }> {
  const data = proposalToRevisionData(proposal);
  if (effectiveDateOverride) data.effectiveDate = effectiveDateOverride;

  if (proposal.blockReason?.code === "NO_CHANGE") {
    // M4 : échéance sans variation → révision à 0 % enregistrée comme traitée.
    const revision = await tx.rentRevision.create({
      data: {
        leaseId,
        ...data,
        newRentHT: proposal.previousRentHT,
        formula: data.formula ?? proposal.blockReason.message,
        status: "VALIDEE",
        isValidated: true,
        validatedAt: new Date(),
        validatedBy: userId,
        source: "MANUEL",
        createdById: userId,
      },
    });
    if (proposal.reference && !proposal.isFixedRate) {
      await tx.lease.update({
        where: { id: leaseId },
        data: {
          baseIndexValue: proposal.reference.value,
          baseIndexQuarter: formatIndexQuarter(proposal.reference.quarter, proposal.reference.year),
        },
      });
    }
    return { id: revision.id, autoValidated: true };
  }

  const revision = await tx.rentRevision.create({
    data: {
      leaseId,
      ...data,
      status: "PROPOSEE",
      isValidated: false,
      source: "MANUEL",
      createdById: userId,
    },
  });
  return { id: revision.id, autoValidated: false };
}

/**
 * Prépare la révision due d'un bail. Le calcul est entièrement serveur
 * (computeRevisionProposal) ; les valeurs d'indice transmises par l'écran ne
 * servent qu'à refuser un aperçu obsolète.
 */
export async function createManualRevision(
  societyId: string,
  input: CreateManualRevisionInput
): Promise<ActionResult<{ id: string; autoValidated: boolean }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = createManualRevisionSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const loaded = await loadLeaseRevisionProposal(prisma, societyId, parsed.data.leaseId);
    if (!loaded || loaded.lease.status !== "EN_COURS")
      return { success: false, error: "Bail introuvable ou inactif" };
    const { lease, proposal } = loaded;

    const reason = proposal.blockReason;
    const consumable = reason?.code === "NO_CHANGE" && proposal.isDue;
    if (reason && !consumable) return { success: false, error: reason.message };
    if (!proposal.effectiveDate) return { success: false, error: "Échéance de révision introuvable" };

    // Aperçu obsolète : l'écran affichait un autre indice que celui calculé.
    if (
      parsed.data.newIndexQuarter &&
      proposal.reference &&
      parsed.data.newIndexQuarter !== formatIndexQuarter(proposal.reference.quarter, proposal.reference.year)
    ) {
      return {
        success: false,
        error: `L'indice applicable est ${formatIndexQuarter(proposal.reference.quarter, proposal.reference.year)} et non ${parsed.data.newIndexQuarter} : rechargez la page.`,
      };
    }

    let effectiveOverride: Date | undefined;
    if (parsed.data.effectiveDate) {
      const requested = startOfDay(parsed.data.effectiveDate);
      if (requested.getTime() < startOfDay(proposal.effectiveDate).getTime()) {
        return {
          success: false,
          error: `La date d'effet ne peut pas précéder le ${proposal.effectiveDate.toLocaleDateString("fr-FR")}.`,
        };
      }
      effectiveOverride = requested;
    }

    let created: { id: string; autoValidated: boolean };
    try {
      created = await prisma.$transaction((tx) =>
        createRevisionFromProposal(tx, proposal, lease.id, context.userId, effectiveOverride),
      );
    } catch (error) {
      // I3 : index unique partiel — une proposition existe déjà (double clic).
      if (isUniqueViolation(error)) return { success: false, error: "Une révision est déjà en attente de validation." };
      throw error;
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "RentRevision",
      entityId: created.id,
      details: {
        source: "MANUEL",
        leaseId: lease.id,
        autoValidated: created.autoValidated,
        scheduledDate: proposal.scheduledDate?.toISOString() ?? null,
        effectiveDate: (effectiveOverride ?? proposal.effectiveDate).toISOString(),
        previousRentHT: proposal.previousRentHT,
        newRentHT: created.autoValidated ? proposal.previousRentHT : proposal.newRentHT,
        indexType: lease.indexType,
        formula: proposal.formula,
        alerts: proposal.alerts.map((a) => a.code),
      },
    });

    revalidateRevisionPaths(societyId, lease.id);
    return { success: true, data: created };
  } catch (error) {
    return handleActionError(error, "createManualRevision", "Erreur lors de la création de la révision");
  }
}

/**
 * Recalcule une proposition devenue obsolète (loyer modifié par un avenant) :
 * l'ancienne est conservée en REJETEE (motif « recalculée ») et une nouvelle
 * proposition couvre la même échéance avec le loyer actuel.
 */
export async function recalculateRevision(
  societyId: string,
  revisionId: string
): Promise<ActionResult<{ id: string; autoValidated: boolean }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    const parsed = recalculateRevisionSchema.safeParse({ revisionId });
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const revision = await prisma.rentRevision.findFirst({
      where: { id: revisionId, lease: { societyId } },
      select: { id: true, leaseId: true, status: true, previousRentHT: true, newRentHT: true },
    });
    if (!revision) return { success: false, error: "Révision introuvable" };
    if (revision.status !== "PROPOSEE") return { success: false, error: "Seule une révision en attente peut être recalculée" };

    const loaded = await loadLeaseRevisionProposal(prisma, societyId, revision.leaseId);
    if (!loaded || loaded.lease.status !== "EN_COURS") return { success: false, error: "Bail introuvable ou inactif" };

    // Recalcul sans la proposition obsolète : même échéance, loyer actuel.
    const ctx = await buildRevisionProposalContext(prisma, loaded.lease);
    ctx.revisions = ctx.revisions.filter((r) => r.id !== revisionId);
    const proposal = computeRevisionProposal(loaded.lease, ctx);
    const reason = proposal.blockReason;
    if (reason && !(reason.code === "NO_CHANGE" && proposal.isDue)) return { success: false, error: reason.message };

    const created = await prisma.$transaction(async (tx) => {
      const closed = await tx.rentRevision.updateMany({
        where: { id: revisionId, status: "PROPOSEE" },
        data: {
          status: "REJETEE",
          isValidated: false,
          rejectedAt: new Date(),
          rejectedById: context.userId,
          rejectionReason: "Recalculée : loyer du bail modifié depuis la proposition",
        },
      });
      if (closed.count !== 1) throw new RevisionConflictError("Cette révision a déjà été traitée");
      return createRevisionFromProposal(tx, proposal, loaded.lease.id, context.userId);
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "RentRevision",
      entityId: revisionId,
      details: {
        action: "recalculate",
        leaseId: loaded.lease.id,
        replacedBy: created.id,
        previousProposal: { previousRentHT: revision.previousRentHT, newRentHT: revision.newRentHT },
        newProposal: { previousRentHT: proposal.previousRentHT, newRentHT: proposal.newRentHT },
      },
    });

    revalidateRevisionPaths(societyId, loaded.lease.id);
    return { success: true, data: created };
  } catch (error) {
    return handleActionError(error, "recalculateRevision", "Erreur lors du recalcul de la révision");
  }
}

// ── Notification au locataire ──────────────────────────────────────────────

/**
 * Enregistre la date de notification (demande) au locataire — ex. LRAR
 * envoyée hors application. Sert de date de demande pour l'effet d'une
 * révision d'habitation ou triennale (I4).
 */
export async function markRevisionNotified(
  societyId: string,
  input: MarkRevisionNotifiedInput
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    const parsed = markRevisionNotifiedSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const revision = await prisma.rentRevision.findFirst({
      where: { id: parsed.data.revisionId, lease: { societyId } },
      select: {
        id: true,
        leaseId: true,
        status: true,
        notifiedAt: true,
        effectiveDate: true,
        lease: { select: { leaseType: true, indexationRegime: true } },
      },
    });
    if (!revision) return { success: false, error: "Révision introuvable" };
    if (revision.status === "REJETEE" || revision.status === "RENONCEE")
      return { success: false, error: "Cette révision a été abandonnée" };
    if (parsed.data.notifiedAt.getTime() > Date.now())
      return { success: false, error: "La date de notification ne peut pas être dans le futur" };
    // A536 : une révision validée n'accepte pas une demande postérieure à sa date d'effet.
    if (revision.status === "VALIDEE") {
      const afterEffect = notificationAfterEffectError({
        regime: resolveIndexationRegime(revision.lease),
        status: revision.status,
        effectiveDate: revision.effectiveDate,
        notifiedAt: parsed.data.notifiedAt,
      });
      if (afterEffect) return { success: false, error: afterEffect };
    }

    await prisma.rentRevision.update({
      where: { id: revision.id },
      data: {
        notifiedAt: parsed.data.notifiedAt,
        // Relecture R14 : une date saisie à la main remplace toute preuve de courriel antérieure
        // (la requête de contrôle des triennales n'y voit plus une date venue d'un courriel).
        notificationProofId: parsed.data.notificationProofId ?? null,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "RentRevision",
      entityId: revision.id,
      details: {
        action: "mark_notified",
        leaseId: revision.leaseId,
        before: revision.notifiedAt?.toISOString() ?? null,
        after: parsed.data.notifiedAt.toISOString(),
      },
    });

    revalidateRevisionPaths(societyId, revision.leaseId);
    return { success: true };
  } catch (error) {
    return handleActionError(error, "markRevisionNotified", "Erreur lors de l'enregistrement de la notification");
  }
}

/** Calcul présenté avant l'envoi d'une nouvelle demande datée (dates en ISO). */
export type DatedDemandPreview = {
  previousRentHT: number;
  newRentHT: number;
  previousEffectiveDate: string;
  effectiveDate: string;
  anniversaryDate: string;
};

/**
 * Nouvelle demande datée (habitation, décision B du 17/12/2026) : calcul montré dans la
 * fenêtre d'envoi — ancien loyer, nouveau loyer, date d'effet (jour de l'envoi). Mêmes
 * contrôles que l'envoi (`prepareDatedDemand`) : un refus (délai d'un an, gel F/G, paliers)
 * est affiché avant tout envoi. Lecture seule.
 */
export async function previewRevisionDatedDemand(
  societyId: string,
  revisionId: string,
): Promise<ActionResult<DatedDemandPreview>> {
  try {
    await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    const prepared = await prepareDatedDemand(societyId, revisionId, new Date());
    if (!prepared.ok) return { success: false, error: prepared.error };
    const { plan } = prepared;
    return {
      success: true,
      data: {
        previousRentHT: plan.previousRentHT,
        newRentHT: plan.newRentHT,
        previousEffectiveDate: plan.previousEffectiveDate.toISOString(),
        effectiveDate: plan.effectiveDate.toISOString(),
        anniversaryDate: plan.anniversaryDate.toISOString(),
      },
    };
  } catch (error) {
    return handleActionError(error, "previewRevisionDatedDemand", "Erreur lors du calcul de la nouvelle demande");
  }
}

/** Envoi accepté mais non entièrement enregistré : identifiants rendus au navigateur pour la reprise. */
export type AcceptedRevisionSend = {
  proofId: string | null;
  providerMessageId: string | null;
  sentAt: string;
  storagePath: string | null;
};

type SendRevisionNotificationData = {
  sent: true;
  letterStored: boolean;
  recordPending?: boolean;
  warning?: string;
  accepted?: AcceptedRevisionSend;
};

/** Espace de noms du verrou consultatif « un envoi à la fois par révision » (A538, relecture R13). */
const REVISION_SEND_LOCK_NAMESPACE = 74535;

/**
 * Réserve l'envoi (décision A du 17/12/2026) : transaction courte sous verrou consultatif
 * transactionnel (`pg_advisory_xact_lock`, relâché au COMMIT), qui relit les preuves de la
 * révision (`revisionSendReservationRefusal`) puis crée la preuve « en cours d'envoi » qui
 * sert de réservation. Aucune connexion n'est tenue pendant l'envoi : la réservation vit
 * dans la base, plus dans une transaction ouverte.
 */
async function reserveRevisionSend(input: {
  societyId: string;
  userId: string;
  revision: RevisionLetterRecord;
  to: string;
  now: Date;
  resend: boolean;
}): Promise<{ ok: true; proofId: string } | { ok: false; error: string }> {
  const { societyId, revision } = input;
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REVISION_SEND_LOCK_NAMESPACE}::int, hashtext(${revision.id}))`;
      const proofs = await tx.emailDeliveryProof.findMany({
        where: {
          societyId,
          entityType: "RentRevision",
          entityId: revision.id,
          status: { in: [...RECORD_CANDIDATE_STATUSES] },
        },
        select: { status: true, providerMessageId: true, createdAt: true, sentAt: true },
      });
      const refusal = revisionSendReservationRefusal(proofs, new Date(), { resend: input.resend });
      if (refusal) return { ok: false as const, error: refusal };
      const reservation = await tx.emailDeliveryProof.create({
        data: {
          societyId,
          sentById: input.userId,
          entityType: "RentRevision",
          entityId: revision.id,
          tenantId: revision.lease.tenantId,
          leaseId: revision.lease.id,
          recipientEmail: input.to,
          subject: REVISION_SEND_RESERVATION_SUBJECT,
          provider: "resend",
          status: "SENDING",
          evidence: { type: "REVISION_NOTIFICATION", reservation: true, reservedAt: input.now.toISOString() },
        },
        select: { id: true },
      });
      return { ok: true as const, proofId: reservation.id };
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
}

/**
 * Retire une réservation qui n'a jamais donné lieu à un envoi : seulement si la preuve porte
 * encore l'objet provisoire (jamais complétée, donc jamais transmise à la messagerie). Une
 * preuve en échec ou à l'issue incertaine est conservée. Sans effet si le retrait échoue :
 * la réservation est tenue pour abandonnée au bout de dix minutes.
 */
async function releaseRevisionSendReservation(societyId: string, proofId: string): Promise<void> {
  try {
    await prisma.emailDeliveryProof.deleteMany({
      where: {
        id: proofId,
        societyId,
        status: "SENDING",
        providerMessageId: null,
        subject: REVISION_SEND_RESERVATION_SUBJECT,
      },
    });
  } catch (error) {
    console.error("[sendRevisionNotification] Réservation d'envoi non retirée (abandonnée après dix minutes) :", error);
  }
}

/**
 * Notifie le locataire d'une révision de loyer par email avec le courrier
 * PDF joint (M8). Possible dès la proposition.
 * - Un envoi à la fois (décision A du 17/12/2026) : réservation par la preuve d'envoi, créée
 *   dans une transaction courte sous verrou consultatif (`reserveRevisionSend`), puis envoi
 *   HORS transaction et écritures conditionnelles. Envoi en cours (preuve « en cours
 *   d'envoi » de moins de dix minutes) ou envoi accepté récent : refus, rien n'est envoyé.
 *   Un envoi déjà accepté n'est renvoyé que sur demande explicite (`resend`, « Renvoyer »).
 * - Valeur de demande (A535) : en habitation et dans les régimes sans forme imposée,
 *   le premier envoi fixe `notifiedAt` et la preuve d'envoi (`notificationProofId`) ;
 *   en révision triennale le courriel est informatif (`isEmailNotificationADemand`) :
 *   il ne fixe jamais la date de demande, saisie par « Marquer notifiée ». Écriture
 *   conditionnelle (`notifiedAt` encore vide) : une date saisie entre-temps n'est jamais écrasée.
 * - Nouvelle demande datée (décision B du 17/12/2026) : habitation validée dont l'effet est
 *   passé sans demande → le courriel vaut demande datée du jour de l'envoi, la date d'effet
 *   devient ce jour (art. 17-1, I), après contrôle du délai d'un an, du gel F/G et des
 *   paliers (`prepareDatedDemand`) ; écriture conditionnelle et journalisée (`applyDatedDemand`).
 * - Archive propre à l'envoi (A537) : PDF déposé AVANT l'envoi sous un chemin unique, sans
 *   remplacement, inscrit sur la preuve ; document GED créé seulement après l'acceptation.
 *   Refus de la messagerie : PDF retiré et preuve détachée. Issue inconnue : PDF conservé,
 *   preuve laissée « en cours d'envoi », envoi signalé incertain.
 * - Envoi accepté = envoyé (A538) : aucune étape postérieure ne transforme le résultat en
 *   échec. Un enregistrement incomplet est signalé (`recordPending`) et repris par
 *   `resumeRevisionNotificationRecord`, sans renvoyer de courriel.
 */
export async function sendRevisionNotification(
  societyId: string,
  revisionId: string,
  options?: { resend?: boolean },
): Promise<ActionResult<SendRevisionNotificationData>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    const revision = await loadRevisionLetterRecord(societyId, revisionId);
    if (!revision) return { success: false, error: "Révision introuvable" };
    if (revision.status === "REJETEE" || revision.status === "RENONCEE") {
      return { success: false, error: "Cette révision a été abandonnée : aucune notification à envoyer" };
    }
    const tenant = revision.lease.tenant;
    const to = tenant.billingEmail || tenant.email;
    if (!to) return { success: false, error: "Aucune adresse email pour ce locataire" };

    const now = new Date();
    const regime = resolveIndexationRegime(revision.lease);
    let datedPlan: DatedDemandPlan | null = null;
    if (
      isDatedDemandCase(
        { regime, status: revision.status, effectiveDate: revision.effectiveDate, notifiedAt: revision.notifiedAt },
        now,
      )
    ) {
      const prepared = await prepareDatedDemand(societyId, revision.id, now);
      if (!prepared.ok) return { success: false, error: prepared.error };
      datedPlan = prepared.plan;
    }

    const reservation = await reserveRevisionSend({
      societyId,
      userId: context.userId,
      revision,
      to,
      now,
      resend: options?.resend === true,
    });
    if (!reservation.ok) return { success: false, error: reservation.error };

    let result: ActionResult<SendRevisionNotificationData>;
    try {
      result = await performRevisionNotification({
        userId: context.userId,
        societyId,
        revision,
        to,
        now,
        datedPlan,
        reservedProofId: reservation.proofId,
      });
    } catch (error) {
      await releaseRevisionSendReservation(societyId, reservation.proofId);
      throw error;
    }
    // Échec sans envoi : la réservation (jamais complétée) est retirée ; sinon conservée.
    if (!result.success) await releaseRevisionSendReservation(societyId, reservation.proofId);
    return result;
  } catch (error) {
    return handleActionError(error, "sendRevisionNotification", "Erreur lors de l'envoi de la notification");
  }
}

async function performRevisionNotification(input: {
  userId: string;
  societyId: string;
  revision: RevisionLetterRecord;
  to: string;
  now: Date;
  datedPlan: DatedDemandPlan | null;
  reservedProofId: string;
}): Promise<ActionResult<SendRevisionNotificationData>> {
  const { userId, societyId, revision, to, now, datedPlan } = input;
  const regime = resolveIndexationRegime(revision.lease);
  // Triennale validée dont l'effet est passé sans demande : courriel informatif (le courriel
  // ne vaut jamais demande en triennale). Habitation : nouvelle demande datée (`datedPlan`).
  const effectWithoutDemand =
    !datedPlan &&
    isEffectWithoutDemand(
      { regime, status: revision.status, effectiveDate: revision.effectiveDate, notifiedAt: revision.notifiedAt },
      now,
    );
  const emailIsDemand = isEmailNotificationADemand(regime) && !effectWithoutDemand;
  const setsDemand = emailIsDemand && !revision.notifiedAt && !datedPlan;

  const letter = await buildRevisionLetterDataWithLogo(revision, now);
  const { renderRevisionLetterPdf, revisionLetterFileName } = await import("@/lib/revision-letter-pdf");
  const pdfBuffer = await renderRevisionLetterPdf(letter);
  const fileName = revisionLetterFileName(letter);
  const society = revision.lease.society;

  const emailQuotaError = await consumeEmailQuota(societyId);
  if (emailQuotaError) return { success: false, error: emailQuotaError };

  // A537 : PDF propre à cet envoi, déposé avant l'envoi (non bloquant si absent).
  const storagePath = await uploadRevisionLetter({ societyId, fileName, buffer: pdfBuffer });

  const { sendRevisionNotificationEmail } = await import("@/lib/email");
  let result: Awaited<ReturnType<typeof sendRevisionNotificationEmail>>;
  try {
    result = await sendRevisionNotificationEmail({
      to,
      tenantName: letter.tenant.name,
      societyName: society?.name ?? "Bailleur",
      lotLabel: letter.propertyLabel,
      effectiveDate: letter.effectiveDate.toLocaleDateString("fr-FR"),
      effectiveDateValue: letter.effectiveDate,
      triennialInformation: letter.triennialInformation === true,
      effectOverride: letter.datedDemand || letter.effectOnDemandDate ? revisionLetterEffect(letter) : null,
      datedDemand: letter.datedDemand === true,
      reservedProofId: input.reservedProofId,
      previousRentHT: revision.previousRentHT,
      newRentHT: revision.newRentHT,
      indexType: revision.indexType,
      regime: letter.regime,
      lastFixationRentHT: letter.lastFixationRentHT,
      formula: revision.formula ?? `${revision.previousRentHT.toFixed(2)} → ${revision.newRentHT.toFixed(2)} HT`,
      contactEmail: society?.email ?? undefined,
      pdfAttachment: storagePath
        ? { filename: fileName, content: pdfBuffer, storagePath }
        : { filename: fileName, content: pdfBuffer },
      now,
      proofContext: {
        societyId,
        sentById: userId,
        entityType: "RentRevision",
        entityId: revision.id,
        tenantId: revision.lease.tenantId,
        leaseId: revision.lease.id,
        recipientName: letter.tenant.name,
        evidence: {
          type: "REVISION_NOTIFICATION",
          regime: letter.regime,
          effectiveDate: letter.triennialInformation ? null : letter.effectiveDate.toISOString(),
          triennialInformation: letter.triennialInformation === true,
          effectWithoutDemand,
          // Décision B du 17/12/2026 : relu par la reprise si l'écriture n'aboutit pas.
          ...(datedPlan
            ? {
                datedDemand: {
                  previousEffectiveDate: datedPlan.previousEffectiveDate.toISOString(),
                  effectiveDate: datedPlan.effectiveDate.toISOString(),
                },
              }
            : {}),
          pdfFileName: fileName,
          letterStoragePath: storagePath,
          // A535 : ce courriel vaut-il demande de révision ? (relu par la reprise, R13)
          isDemand: emailIsDemand,
        },
      },
    });
  } catch (error) {
    // Exception sans réponse : l'issue est inconnue, le courriel a pu partir.
    result = { success: false, error: error instanceof Error ? error.message : String(error), uncertain: true };
  }

  if (!result.success) {
    return handleRefusedOrUncertainSend({ userId, societyId, revision, result, storagePath, to });
  }

  // ── Envoi accepté : plus aucun échec présenté comme « à renvoyer » (A538). ──
  let recordPending = false;
  // Date de demande : écriture conditionnelle, jamais d'écrasement d'une date saisie entre-temps.
  if (setsDemand) {
    try {
      await prisma.rentRevision.updateMany({
        where: { id: revision.id, notifiedAt: null },
        data: { notifiedAt: now, notificationProofId: result.proofId ?? null },
      });
    } catch (error) {
      console.error("[sendRevisionNotification] Courriel envoyé, date de notification non enregistrée :", error);
      recordPending = true;
    }
  }
  const warnings: string[] = [];
  let datedDemandOutcome: string | null = null;
  if (datedPlan) {
    datedDemandOutcome = await recordDatedDemandAfterSend({
      userId,
      societyId,
      revision,
      plan: datedPlan,
      notifiedAt: now,
      proofId: result.proofId ?? null,
    });
    if (datedDemandOutcome === null) recordPending = true;
    else warnings.push(datedDemandOutcome);
  }
  if (storagePath) {
    try {
      await prisma.rentRevision.update({ where: { id: revision.id }, data: { notificationFileUrl: storagePath } });
    } catch (error) {
      console.error("[sendRevisionNotification] Courriel envoyé, courrier envoyé non rattaché à la révision :", error);
      recordPending = true;
    }
    try {
      await fileRevisionLetterDocument({
        societyId,
        leaseId: revision.lease.id,
        tenantId: revision.lease.tenantId,
        fileName,
        storagePath,
        fileSize: pdfBuffer.length,
        description: `${letter.datedDemand ? "Demande de révision de loyer" : "Courrier de révision de loyer"} (effet au ${formatDateFr(letter.effectiveDate)}) envoyé par email le ${formatDateFr(now)}`,
      });
    } catch (error) {
      console.error("[sendRevisionNotification] Courriel envoyé, courrier non classé dans les documents :", error);
      warnings.push("Le courrier envoyé n'a pas pu être classé dans les documents ; il reste joint à la preuve d'envoi.");
    }
  }

  try {
    await createAuditLog({
      societyId,
      userId,
      action: "SEND_EMAIL",
      entity: "RentRevision",
      entityId: revision.id,
      details: {
        to,
        type: "REVISION_NOTIFICATION",
        resendEmailId: result.emailId ?? null,
        proofId: result.proofId ?? null,
        status: revision.status,
        regime: letter.regime,
        effectiveDate: letter.effectiveDate.toISOString(),
        letterStoragePath: storagePath,
        resent: Boolean(revision.notifiedAt),
        isDemand: emailIsDemand,
        effectWithoutDemand,
        datedDemand: datedPlan !== null,
        recordPending,
      },
    });
  } catch (error) {
    console.error("[sendRevisionNotification] Journal d'audit non écrit :", error);
  }

  revalidateRevisionPaths(societyId, revision.lease.id);
  if (effectWithoutDemand) {
    // Triennale seulement (habitation : nouvelle demande datée, ci-dessus).
    warnings.push(
      `Courriel informatif envoyé : la révision a pris effet le ${formatDateFr(revision.effectiveDate)} sans demande enregistrée. Ce courriel ne vaut pas demande (aucune date ni preuve de demande enregistrée) ; l'écart reste signalé sur la révision et se règle à la main.`,
    );
  }
  if (recordPending) {
    warnings.unshift(
      "Le courriel est bien parti : ne le renvoyez pas. Son enregistrement sur la révision (date de notification, courrier envoyé) n'a pas abouti : utilisez « Reprendre l'enregistrement ».",
    );
  }
  return {
    success: true,
    data: {
      sent: true,
      letterStored: Boolean(storagePath),
      ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
      ...(recordPending
        ? {
            recordPending: true,
            accepted: {
              proofId: result.proofId ?? null,
              providerMessageId: result.emailId ?? null,
              sentAt: now.toISOString(),
              storagePath,
            },
          }
        : {}),
    },
  };
}

/**
 * Nouvelle demande datée acceptée par la messagerie (décision B du 17/12/2026) : écrit la
 * date de demande, sa preuve et la nouvelle date d'effet (`applyDatedDemand`, conditionnel),
 * journalise la modification de la révision validée et relève les appels de loyer émis.
 * Renvoie le message à afficher, ou null si l'écriture est à reprendre (« Reprendre
 * l'enregistrement »). Ne lève jamais : le courriel est parti.
 */
async function recordDatedDemandAfterSend(input: {
  userId: string;
  societyId: string;
  revision: RevisionLetterRecord;
  plan: DatedDemandPlan;
  notifiedAt: Date;
  proofId: string | null;
}): Promise<string | null> {
  const { societyId, revision, plan } = input;
  let applied: { written: boolean; reason?: string };
  try {
    applied = await applyDatedDemand({
      revisionId: revision.id,
      leaseId: revision.lease.id,
      previousEffectiveDate: plan.previousEffectiveDate,
      effectiveDate: plan.effectiveDate,
      notifiedAt: input.notifiedAt,
      proofId: input.proofId,
      newRentHT: plan.newRentHT,
    });
  } catch (error) {
    console.error("[sendRevisionNotification] Courriel envoyé, nouvelle demande datée non enregistrée :", error);
    return null;
  }
  let invoices: Awaited<ReturnType<typeof datedDemandInvoices>> = { toRegularize: [], notRegularizedCount: 0 };
  if (applied.written) {
    try {
      invoices = await datedDemandInvoices({
        societyId,
        leaseId: revision.lease.id,
        previousEffectiveDate: plan.previousEffectiveDate,
        effectiveDate: plan.effectiveDate,
      });
    } catch (error) {
      console.error("[sendRevisionNotification] Appels de loyer concernés non relevés :", error);
    }
  }
  try {
    await createAuditLog({
      societyId,
      userId: input.userId,
      action: "UPDATE",
      entity: "RentRevision",
      entityId: revision.id,
      details: {
        action: "dated_demand",
        leaseId: revision.lease.id,
        written: applied.written,
        reason: applied.reason ?? null,
        notifiedAt: input.notifiedAt.toISOString(),
        notificationProofId: input.proofId,
        before: { effectiveDate: plan.previousEffectiveDate.toISOString(), notifiedAt: null },
        after: { effectiveDate: plan.effectiveDate.toISOString(), notifiedAt: input.notifiedAt.toISOString() },
        previousRentHT: plan.previousRentHT,
        newRentHT: plan.newRentHT,
        invoicesToRegularize: invoices.toRegularize.map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber })),
        invoicesNotRegularizedCount: invoices.notRegularizedCount,
      },
    });
  } catch (error) {
    console.error("[sendRevisionNotification] Journal d'audit non écrit :", error);
  }
  if (!applied.written) {
    return `Demande datée envoyée, mais la révision n'a pas été mise à jour : ${applied.reason ?? "elle a changé pendant l'envoi"} Vérifiez la révision ; la preuve d'envoi fait foi de la date de la demande (${formatDateFr(input.notifiedAt)}).`;
  }
  const parts = [
    `Nouvelle demande datée envoyée : la révision prend effet le ${formatDateFr(plan.effectiveDate)} (date de la demande) au lieu du ${formatDateFr(plan.previousEffectiveDate)}, loyer révisé ${plan.newRentHT.toFixed(2)} € HT.`,
  ];
  if (invoices.toRegularize.length > 0) {
    parts.push(
      `${invoices.toRegularize.length} appel(s) de loyer émis pour la période qui suit la demande sont à régulariser (${invoices.toRegularize.map((i) => i.invoiceNumber ?? "sans numéro").join(", ")}) : aucune correction automatique, voir « Impact facturation ».`,
    );
  }
  if (invoices.notRegularizedCount > 0) {
    parts.push(
      `${invoices.notRegularizedCount} appel(s) émis entre le ${formatDateFr(plan.previousEffectiveDate)} et la demande ne sont pas régularisés.`,
    );
  }
  return parts.join(" ");
}

/**
 * Courriel non accepté. Refus explicite : le PDF déposé est retiré (réponse du stockage
 * contrôlée) et la preuve en échec ne pointe plus vers lui. Issue inconnue : le PDF est
 * conservé avec sa preuve « en cours d'envoi », et le message demande de vérifier avant
 * tout renvoi (relecture R13).
 */
async function handleRefusedOrUncertainSend(input: {
  userId: string;
  societyId: string;
  revision: RevisionLetterRecord;
  result: { error?: string; proofId?: string; emailId?: string; uncertain?: boolean; notSent?: boolean };
  storagePath: string | null;
  to: string;
}): Promise<ActionResult<SendRevisionNotificationData>> {
  const { societyId, revision, result, storagePath } = input;
  if (result.notSent) {
    // Réservation non confirmée : aucun appel à la messagerie, le PDF déposé est retiré.
    if (storagePath && !(await removeRevisionLetterFile(storagePath))) {
      console.error("[sendRevisionNotification] Courrier non envoyé resté dans le stockage :", storagePath);
    }
    return { success: false, error: result.error ?? "Rien n'a été envoyé." };
  }
  if (result.uncertain) {
    try {
      await createAuditLog({
        societyId,
        userId: input.userId,
        action: "SEND_EMAIL",
        entity: "RentRevision",
        entityId: revision.id,
        details: {
          to: input.to,
          type: "REVISION_NOTIFICATION",
          outcome: "uncertain",
          proofId: result.proofId ?? null,
          letterStoragePath: storagePath,
          error: result.error ?? null,
        },
      });
    } catch (error) {
      console.error("[sendRevisionNotification] Journal d'audit non écrit :", error);
    }
    return {
      success: false,
      error:
        "Issue de l'envoi incertaine : la messagerie n'a pas répondu à temps et le courriel a pu partir. Ne le renvoyez pas tout de suite : consultez sa preuve d'envoi (Documents › Preuves d'envoi). S'il est confirmé, « Reprendre l'enregistrement » apparaîtra sur la révision.",
    };
  }

  if (storagePath) {
    const removed = await removeRevisionLetterFile(storagePath);
    if (result.proofId) {
      try {
        // Preuve en échec : elle ne doit plus désigner un fichier retiré.
        await prisma.emailDeliveryProof.updateMany({
          where: { id: result.proofId, societyId, attachmentStoragePath: storagePath },
          data: { attachmentStoragePath: null },
        });
      } catch (error) {
        console.error("[sendRevisionNotification] Preuve en échec non détachée du courrier retiré :", error);
      }
    }
    if (!removed) console.error("[sendRevisionNotification] Courrier non envoyé resté dans le stockage :", storagePath);
  }
  return {
    success: false,
    error: `Courriel refusé par la messagerie, rien n'a été envoyé ni enregistré : ${result.error ?? "erreur inconnue"}. Corrigez la cause puis renvoyez.`,
  };
}

/**
 * Reprend l'enregistrement d'un envoi déjà accepté (A538), SANS renvoyer de courriel.
 * Relit les preuves d'envoi de la révision et écrit ce qu'elles disent et que la révision
 * ne reflète pas (`computeRevisionRecordGap`) :
 * - preuves acceptées seulement (SENT, DELIVERY_DELAYED, DELIVERED, ou SENDING avec un
 *   identifiant du prestataire) ; BOUNCED, COMPLAINED et FAILED écartées ;
 * - la date de demande vient de la première preuve qui valait demande d'après la preuve
 *   elle-même (`evidence.isDemand`), jamais du régime actuel du bail ; écriture
 *   conditionnelle (`notifiedAt` encore vide) et contrôle A536 ;
 * - le dernier courrier envoyé alimente `notificationFileUrl`.
 * Preuve absente (création impossible) : l'identifiant du prestataire rendu par l'envoi
 * (`accepted.providerMessageId`) suffit ; la valeur de demande suit alors le régime du bail
 * et le chemin du courrier n'est retenu que sous le préfixe de la société.
 * Idempotente : sans écart, rien n'est écrit.
 */
export async function resumeRevisionNotificationRecord(
  societyId: string,
  revisionId: string,
  accepted?: Partial<AcceptedRevisionSend> | null,
): Promise<ActionResult<{ updated: boolean; warning?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    const revision = await loadRevisionLetterRecord(societyId, revisionId);
    if (!revision) return { success: false, error: "Révision introuvable" };
    const regime = resolveIndexationRegime(revision.lease);

    const stored = await prisma.emailDeliveryProof.findMany({
      where: {
        societyId,
        entityType: "RentRevision",
        entityId: revision.id,
        status: { in: [...RECORD_CANDIDATE_STATUSES] },
      },
      orderBy: { sentAt: "asc" },
      select: { id: true, sentAt: true, status: true, providerMessageId: true, attachmentStoragePath: true, evidence: true },
    });
    const proofs: RevisionProofForRecord[] = stored.map((p) => ({ ...p }));

    const hintProviderId = typeof accepted?.providerMessageId === "string" && accepted.providerMessageId ? accepted.providerMessageId : null;
    if (hintProviderId) {
      const matching = proofs.find((p) => (accepted?.proofId && p.id === accepted.proofId) || p.providerMessageId === hintProviderId);
      if (matching) {
        // Marquage SENT en panne : la preuve reste SENDING sans identifiant ; celui rendu par l'envoi l'atteste.
        if (!matching.providerMessageId) matching.providerMessageId = hintProviderId;
      } else {
        const sentAt = accepted?.sentAt ? new Date(accepted.sentAt) : null;
        const now = Date.now();
        const validSentAt =
          sentAt && !Number.isNaN(sentAt.getTime()) && sentAt.getTime() <= now && sentAt.getTime() > now - 7 * 86_400_000
            ? sentAt
            : null;
        if (!validSentAt) return { success: false, error: "Date d'envoi invalide : enregistrez la notification avec « Marquer notifiée »" };
        const path =
          typeof accepted?.storagePath === "string" && accepted.storagePath.startsWith(revisionLetterStoragePrefix(societyId))
            ? accepted.storagePath
            : null;
        proofs.push({
          id: null,
          sentAt: validSentAt,
          status: "SENDING",
          providerMessageId: hintProviderId,
          attachmentStoragePath: path,
          evidence: { isDemand: isEmailNotificationADemand(regime) },
        });
      }
    }

    const gap = computeRevisionRecordGap(
      {
        status: revision.status,
        regime,
        effectiveDate: revision.effectiveDate,
        notifiedAt: revision.notifiedAt,
        notificationFileUrl: revision.notificationFileUrl,
      },
      proofs,
    );
    if (!gap.demand && !gap.fileUrl) {
      if (gap.demandConflict) return { success: false, error: gap.demandConflict };
      if (!proofs.some((p) => p.status !== "SENDING" || p.providerMessageId)) {
        return { success: false, error: "Aucun envoi accepté n'est enregistré pour cette révision" };
      }
      return { success: true, data: { updated: false } };
    }

    let updated = false;
    let datedDemandReason: string | null = null;
    if (gap.demand?.datedDemand) {
      // Nouvelle demande datée (décision B du 17/12/2026) : date de demande ET date d'effet.
      const applied = await applyDatedDemand({
        revisionId: revision.id,
        leaseId: revision.lease.id,
        previousEffectiveDate: gap.demand.datedDemand.previousEffectiveDate,
        effectiveDate: gap.demand.datedDemand.effectiveDate,
        notifiedAt: gap.demand.notifiedAt,
        proofId: gap.demand.proofId,
        newRentHT: revision.newRentHT,
      });
      updated = applied.written;
      if (!applied.written) datedDemandReason = applied.reason ?? "La révision a changé depuis l'envoi.";
    } else if (gap.demand) {
      const written = await prisma.rentRevision.updateMany({
        where: { id: revision.id, notifiedAt: null },
        data: { notifiedAt: gap.demand.notifiedAt, notificationProofId: gap.demand.proofId },
      });
      updated = (written?.count ?? 0) > 0;
    }
    if (gap.fileUrl) {
      await prisma.rentRevision.update({ where: { id: revision.id }, data: { notificationFileUrl: gap.fileUrl } });
      updated = true;
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "RentRevision",
      entityId: revision.id,
      details: {
        action: "resume_notification_record",
        leaseId: revision.lease.id,
        notifiedAt: gap.demand?.notifiedAt.toISOString() ?? null,
        notificationProofId: gap.demand?.proofId ?? null,
        notificationFileUrl: gap.fileUrl ?? null,
        demandConflict: gap.demandConflict ?? null,
        ...(gap.demand?.datedDemand
          ? {
              datedDemand: {
                before: { effectiveDate: gap.demand.datedDemand.previousEffectiveDate.toISOString(), notifiedAt: null },
                after: {
                  effectiveDate: gap.demand.datedDemand.effectiveDate.toISOString(),
                  notifiedAt: gap.demand.notifiedAt.toISOString(),
                },
                written: datedDemandReason === null,
                reason: datedDemandReason,
              },
            }
          : {}),
      },
    });
    revalidateRevisionPaths(societyId, revision.lease.id);
    const warning = datedDemandReason
      ? `Nouvelle demande datée non enregistrée : ${datedDemandReason}`
      : gap.demand?.datedDemand
        ? `Nouvelle demande datée enregistrée : la révision prend effet le ${formatDateFr(gap.demand.datedDemand.effectiveDate)}. Vérifiez les appels de loyer émis pour la période qui suit (« Impact facturation »).`
        : gap.demandConflict;
    return { success: true, data: { updated, ...(warning ? { warning } : {}) } };
  } catch (error) {
    return handleActionError(error, "resumeRevisionNotificationRecord", "Erreur lors de la reprise de l'enregistrement");
  }
}
