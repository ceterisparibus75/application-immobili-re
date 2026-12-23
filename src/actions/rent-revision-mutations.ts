"use server";

import { revisionRentRefusal } from "@/lib/revision-rent-guard";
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
  downloadRevisionLetterFile,
  fileRevisionLetterDocument,
  fileRevisionLetterDocumentOnce,
  loadRevisionLetterRecord,
  removeRevisionLetterFile,
  revisionLetterStoragePrefix,
  uploadRevisionLetter,
  type RevisionLetterRecord,
} from "@/lib/revision-letter-server";
import {
  RECORD_CANDIDATE_STATUSES,
  REVISION_SEND_RESERVATION_SUBJECT,
  REVISION_UNCERTAIN_RETRY_WINDOW_MS,
  computeRevisionRecordGap,
  markDatedDemandProofCheck,
  proofReferenceDate,
  revisionSendReservationDecision,
  type RevisionProofForRecord,
} from "@/lib/revision-notification-record";
import {
  applyDatedDemandWithRegularization,
  datedDemandGate,
  datedDemandRegularizationMessage,
  prepareDatedDemand,
  type DatedDemandInvoice,
  type DatedDemandPlan,
} from "@/lib/revision-dated-demand-server";
import { createHash } from "node:crypto";
// Import statique (relecture R16) : des imports dynamiques simultanés du même module ont été
// observés résolvant un module différent sous vitest ; la reprise est appelée en parallèle.
import { resendUncertainEmailDeliveryProof } from "@/lib/email";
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

export async function validateRevision(societyId: string, revisionId: string) {
  return validatePendingRevision(societyId, revisionId, false);
}

export async function validateAndNotifyRevision(societyId: string, revisionId: string) {
  const validation = await validatePendingRevision(societyId, revisionId, true);
  if (!validation.success) return { validated: false as const, error: validation.error };
  const notification = await sendRevisionNotification(societyId, revisionId);
  return { validated: true as const, notification };
}

async function validatePendingRevision(
  societyId: string,
  revisionId: string,
  withNotification: boolean,
): Promise<ActionResult<{ newRentHT: number; effectiveDate: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

    const parsed = validateRevisionSchema.safeParse({ revisionId });
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const revision = await prisma.rentRevision.findFirst({
      where: { id: revisionId, lease: { societyId } },
      include: {
        lease: {
          include: {
            tenant: { select: { billingEmail: true, email: true } },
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

    if (withNotification && revision.notifiedAt)
      return { success: false, error: "Révision déjà notifiée. Utilisez Valider." };
    if (withNotification && !(revision.lease.tenant.billingEmail || revision.lease.tenant.email)?.trim())
      return { success: false, error: "Renseignez le courriel du locataire avant de valider et notifier." };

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
      isFurnished: revision.lease.isFurnished ?? null,
    };
    if (revision.newRentHT - revision.previousRentHT > 0.005 && isDpeFreezeApplicable(freezeInput, effectiveDate)) {
      return { success: false, error: DPE_FREEZE_REFUSAL_MESSAGE };
    }
    const isFixedRate = revision.indexType === "POURCENTAGE_FIXE";
    const newBaseIndexQuarter = isFixedRate ? null : resolveNewBaseIndexQuarter(revision);
    const revisionLabel = `Révision du ${effectiveDate.toLocaleDateString("fr-FR")}`;

    await prisma.$transaction(async (tx) => {
      // Sérialiser les propositions distinctes du même bail avant la relecture.
      await tx.$queryRaw`SELECT "id" FROM "Lease" WHERE "id" = ${revision.leaseId} AND "societyId" = ${societyId} FOR UPDATE`;
      const refusal = await revisionRentRefusal(tx, societyId, revision.leaseId, revision.previousRentHT, {
        ...revision, status: "VALIDEE", effectiveDate, validatedAt: now,
      });
      if (refusal) throw new RevisionConflictError(refusal);
      // Validation atomique : une seule transition PROPOSEE → VALIDEE.
      const claimed = await tx.rentRevision.updateMany({
        where: { id: revisionId, status: "PROPOSEE", ...(withNotification && { notifiedAt: null, updatedAt: revision.updatedAt }) },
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
  const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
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
): Promise<ActionResult<{ datedDemand: true; warning: string } | void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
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
    // Relecture R16 (m8) : une preuve fournie par le navigateur doit être une preuve d'envoi
    // de CETTE révision, dans cette société (aucune clé étrangère ne le garantit).
    if (parsed.data.notificationProofId) {
      const ownProof = await prisma.emailDeliveryProof.findFirst({
        where: {
          id: parsed.data.notificationProofId,
          societyId,
          entityType: "RentRevision",
          entityId: revision.id,
          NOT: { subject: REVISION_SEND_RESERVATION_SUBJECT },
        },
        select: { id: true },
      });
      if (!ownProof) return { success: false, error: "Preuve d'envoi inconnue pour cette révision : rien n'a été enregistré." };
    }
    // A536 : une révision validée n'accepte pas une demande postérieure à sa date d'effet…
    if (revision.status === "VALIDEE") {
      const regime = resolveIndexationRegime(revision.lease);
      const afterEffect = notificationAfterEffectError({
        regime,
        status: revision.status,
        effectiveDate: revision.effectiveDate,
        notifiedAt: parsed.data.notifiedAt,
      });
      // … sauf en habitation sans demande enregistrée (décision « Accepter la saisie » du
      // 17/12/2026, relecture R15) : la date saisie (demande faite par recommandé) vaut
      // nouvelle demande datée, avec les mêmes contrôles que l'envoi.
      if (afterEffect && regime === "LOI_1989" && !revision.notifiedAt) {
        return await markDatedDemandFromInput({
          societyId,
          userId: context.userId,
          revision,
          notifiedAt: parsed.data.notifiedAt,
          proofId: parsed.data.notificationProofId ?? null,
        });
      }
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

/**
 * « Marquer notifiée » en habitation à une date postérieure à l'effet, sans demande
 * enregistrée (décision « Accepter la saisie » du 17/12/2026, relecture R15) : la date saisie
 * vaut nouvelle demande datée. Mêmes contrôles que l'envoi (`datedDemandGate` →
 * `prepareDatedDemand` : délai d'un an, gel F et G, paliers), même écriture conditionnelle
 * (`applyDatedDemand`), mêmes appels « à régulariser ». La date est SAISIE, non prouvée par
 * l'application : le message et le journal le disent.
 */
async function markDatedDemandFromInput(input: {
  societyId: string;
  userId: string;
  revision: {
    id: string;
    leaseId: string;
    status: string;
    notifiedAt: Date | null;
    effectiveDate: Date;
    lease: Parameters<typeof resolveIndexationRegime>[0];
  };
  notifiedAt: Date;
  proofId: string | null;
}): Promise<ActionResult<{ datedDemand: true; warning: string }>> {
  const { societyId, revision } = input;
  // Relecture R16 (I2) : la saisie ne doit jamais effacer en silence une demande envoyée par
  // l'application, ni passer pendant un envoi en cours ou à l'issue incertaine.
  const proofRows = await prisma.emailDeliveryProof.findMany({
    where: { societyId, entityType: "RentRevision", entityId: revision.id, status: { in: [...RECORD_CANDIDATE_STATUSES] } },
    select: {
      id: true,
      status: true,
      providerMessageId: true,
      createdAt: true,
      sentAt: true,
      subject: true,
      errorMessage: true,
      attachmentStoragePath: true,
      evidence: true,
    },
  });
  const proofCheck = markDatedDemandProofCheck(revision, proofRows, input.notifiedAt, new Date());
  if (proofCheck.error) return { success: false, error: proofCheck.error };
  const gate = await datedDemandGate(societyId, revision, input.notifiedAt);
  if (!gate.ok) return { success: false, error: gate.error.replace("Rien n'a été envoyé ni modifié", "Rien n'a été enregistré") };
  if (!gate.plan) return { success: false, error: "Cette révision n'appelle pas de nouvelle demande datée." };
  const plan = gate.plan;
  const applied = await applyDatedDemandWithRegularization(societyId, {
    revisionId: revision.id,
    leaseId: revision.leaseId,
    previousEffectiveDate: plan.previousEffectiveDate,
    effectiveDate: plan.effectiveDate,
    notifiedAt: input.notifiedAt,
    proofId: input.proofId,
    newRentHT: plan.newRentHT,
  });
  if (!applied.written) {
    return { success: false, error: `Rien n'a été enregistré : ${applied.reason ?? "la révision a changé entre-temps."}` };
  }
  const invoices = applied.invoices;
  await createAuditLog({
    societyId,
    userId: input.userId,
    action: "UPDATE",
    entity: "RentRevision",
    entityId: revision.id,
    details: {
      action: "mark_notified",
      leaseId: revision.leaseId,
      datedDemand: true,
      enteredByUser: true,
      before: { effectiveDate: plan.previousEffectiveDate.toISOString(), notifiedAt: null },
      after: { effectiveDate: plan.effectiveDate.toISOString(), notifiedAt: input.notifiedAt.toISOString() },
      previousRentHT: plan.previousRentHT,
      newRentHT: plan.newRentHT,
      invoicesToRegularize: invoices.map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber, gapTTC: i.gapTTC })),
    },
  });
  revalidateRevisionPaths(societyId, revision.leaseId);
  const parts = [
    `Demande du ${formatDateFr(input.notifiedAt)} enregistrée : la révision prend effet le ${formatDateFr(plan.effectiveDate)} (date de la demande) au lieu du ${formatDateFr(plan.previousEffectiveDate)}, loyer révisé ${plan.newRentHT.toFixed(2)} € HT.`,
    "Cette date est celle que vous avez saisie : l'application ne la prouve pas (conservez l'avis de réception ou l'acte).",
  ];
  const regularization = datedDemandRegularizationMessage(invoices, plan);
  if (regularization) parts.push(regularization);
  if (proofCheck.warning) parts.push(proofCheck.warning);
  return { success: true, data: { datedDemand: true, warning: parts.join(" ") } };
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
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "read" });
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

/** Refus « Renvoyer » quand une demande acceptée n'est pas encore enregistrée (relecture R15). */
const ACCEPTED_DEMAND_NOT_RECORDED_MESSAGE =
  "Une demande a déjà été acceptée par la messagerie pour cette révision, mais elle n'est pas encore enregistrée : utilisez « Reprendre l'enregistrement ». Un nouvel envoi adresserait une seconde demande, à une autre date. Rien n'a été envoyé.";

/**
 * Réserve l'envoi (décision A du 17/12/2026, relecture R15) : transaction courte sous verrou
 * consultatif transactionnel (`pg_advisory_xact_lock`, relâché au COMMIT), qui relit les
 * preuves de la révision puis :
 * - refuse si une demande acceptée n'est pas enregistrée (`computeRevisionRecordGap` →
 *   `gap.demand`) : « Reprendre l'enregistrement », jamais une seconde demande ;
 * - applique `revisionSendReservationDecision` : refus, reprise de la preuve à l'issue
 *   incertaine (`retry`, même clé d'idempotence) ou création de la preuve « en cours
 *   d'envoi » qui sert de réservation (date de référence `now` inscrite).
 * Aucune connexion n'est tenue pendant l'envoi.
 */
async function reserveRevisionSend(input: {
  societyId: string;
  userId: string;
  revision: RevisionLetterRecord;
  to: string;
  now: Date;
  resend: boolean;
}): Promise<{ ok: true; kind: "new" | "retry"; proofId: string } | { ok: false; error: string }> {
  const { societyId, revision } = input;
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REVISION_SEND_LOCK_NAMESPACE}::int, hashtext(${revision.id}))`;
      const refusal = await revisionRentRefusal(tx, societyId, revision.leaseId,
        revision.status === "PROPOSEE" ? revision.previousRentHT : undefined);
      if (refusal) return { ok: false as const, error: refusal };
      const proofs = await tx.emailDeliveryProof.findMany({
        where: {
          societyId,
          entityType: "RentRevision",
          entityId: revision.id,
          status: { in: [...RECORD_CANDIDATE_STATUSES] },
        },
        select: {
          id: true,
          status: true,
          providerMessageId: true,
          createdAt: true,
          sentAt: true,
          subject: true,
          errorMessage: true,
          attachmentStoragePath: true,
          evidence: true,
        },
      });
      const gap = computeRevisionRecordGap(
        {
          status: revision.status,
          regime: resolveIndexationRegime(revision.lease),
          effectiveDate: revision.effectiveDate,
          notifiedAt: revision.notifiedAt,
          notificationFileUrl: revision.notificationFileUrl,
        },
        proofs
          .filter((p) => p.subject !== REVISION_SEND_RESERVATION_SUBJECT)
          .map((p) => ({
            id: p.id,
            sentAt: p.sentAt,
            status: p.status,
            providerMessageId: p.providerMessageId,
            attachmentStoragePath: p.attachmentStoragePath ?? null,
            evidence: p.evidence,
          })),
      );
      if (gap.demand) return { ok: false as const, error: ACCEPTED_DEMAND_NOT_RECORDED_MESSAGE };
      const decision = revisionSendReservationDecision(proofs, new Date(), { resend: input.resend });
      if (decision.kind === "refuse") return { ok: false as const, error: decision.error };
      if (decision.kind === "retry") return { ok: true as const, kind: "retry" as const, proofId: decision.proofId };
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
          evidence: {
            type: "REVISION_NOTIFICATION",
            reservation: true,
            reservedAt: input.now.toISOString(),
            referenceDate: input.now.toISOString(),
          },
        },
        select: { id: true },
      });
      return { ok: true as const, kind: "new" as const, proofId: reservation.id };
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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
    const revision = await loadRevisionLetterRecord(societyId, revisionId);
    if (!revision) return { success: false, error: "Révision introuvable" };
    if (revision.status === "REJETEE" || revision.status === "RENONCEE") {
      return { success: false, error: "Cette révision a été abandonnée : aucune notification à envoyer" };
    }
    const tenant = revision.lease.tenant;
    const to = tenant.billingEmail || tenant.email;
    if (!to) return { success: false, error: "Aucune adresse email pour ce locataire" };

    // Relecture R15 : UNE date de référence, prise à la réservation, date le courrier, la
    // demande (`notifiedAt`) et la nouvelle date d'effet (jour de Paris), même si l'envoi
    // passe minuit ; inscrite sur la preuve (`evidence.referenceDate`) pour la reprise.
    const now = new Date();
    const gate = await datedDemandGate(societyId, revision, now);
    if (!gate.ok) return { success: false, error: gate.error };
    const datedPlan: DatedDemandPlan | null = gate.plan;

    const reservation = await reserveRevisionSend({
      societyId,
      userId: context.userId,
      revision,
      to,
      now,
      resend: options?.resend === true,
    });
    if (!reservation.ok) return { success: false, error: reservation.error };
    if (reservation.kind === "retry") {
      return await retryUncertainRevisionSend({ userId: context.userId, societyId, revision, proofId: reservation.proofId });
    }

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
          // Relecture R15 : date de référence unique (réservation), relue par la reprise.
          referenceDate: now.toISOString(),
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
  let applied: { written: boolean; reason?: string; invoices: DatedDemandInvoice[] };
  try {
    applied = await applyDatedDemandWithRegularization(societyId, {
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
  const invoices = applied.invoices;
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
        invoicesToRegularize: invoices.map((i) => ({
          id: i.id,
          invoiceNumber: i.invoiceNumber,
          billedTTC: i.billedTTC,
          dueTTC: i.dueTTC,
          gapTTC: i.gapTTC,
        })),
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
  const regularization = datedDemandRegularizationMessage(invoices, plan);
  if (regularization) parts.push(regularization);
  return parts.join(" ");
}

/** Expéditeur inscrit sur la preuve (`evidence.sender`, relecture R16), ou null (envois antérieurs). */
function proofSender(evidence: unknown): string | null {
  if (!evidence || typeof evidence !== "object") return null;
  const sender = (evidence as { sender?: unknown }).sender;
  return typeof sender === "string" && sender ? sender : null;
}

/** Le courriel d'origine ne peut pas être reproduit à l'identique : pas de reprise sous la même clé. */
const RETRY_NOT_REPRODUCIBLE_MESSAGE =
  "Le courriel d'origine ne peut pas être reproduit à l'identique (contenu ou courrier joint illisible) : il ne peut pas être repris sans risque de doublon. Vérifiez sa preuve d'envoi (Documents › Preuves d'envoi) ; plus de 23 heures après l'envoi incertain, « Renvoyer » adressera un nouvel envoi. Rien n'a été envoyé.";

/**
 * « Renvoyer » un envoi à l'issue incertaine dans les 23 heures (décision du 17/12/2026,
 * relecture R15) : renvoie EXACTEMENT le courriel d'origine (objet, HTML conservé sur la
 * preuve, destinataire, réponse à, copies, PDF relu dans le stockage et contrôlé par son
 * empreinte) sous LA MÊME clé d'idempotence `mygestia-proof-<id>` : Resend écarte le doublon
 * si le premier est parti. Aucune nouvelle preuve, aucun nouveau PDF, quota non décompté (même
 * envoi). Accepté : la révision est mise à jour depuis les preuves (`recordRevisionFromProofs`,
 * date de référence de l'envoi d'origine) et le courrier classé dans la GED. Toujours
 * incertain : la preuve reste « en cours d'envoi », jamais en échec.
 */
async function retryUncertainRevisionSend(input: {
  userId: string;
  societyId: string;
  revision: RevisionLetterRecord;
  proofId: string;
}): Promise<ActionResult<SendRevisionNotificationData>> {
  const { userId, societyId, revision, proofId } = input;
  const proof = await prisma.emailDeliveryProof.findFirst({
    where: {
      id: proofId,
      societyId,
      entityType: "RentRevision",
      entityId: revision.id,
      status: "SENDING",
      providerMessageId: null,
      NOT: { subject: REVISION_SEND_RESERVATION_SUBJECT },
    },
    select: {
      id: true,
      sentAt: true,
      recipientEmail: true,
      subject: true,
      htmlSnapshot: true,
      htmlSha256: true,
      replyTo: true,
      bcc: true,
      attachmentFileName: true,
      attachmentStoragePath: true,
      attachmentSha256: true,
      evidence: true,
    },
  });
  if (!proof) {
    return { success: false, error: "L'envoi à reprendre a changé entre-temps (confirmé ou en échec) : actualisez la page. Rien n'a été envoyé." };
  }
  const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
  if (!proof.htmlSnapshot || (proof.htmlSha256 && sha256(proof.htmlSnapshot) !== proof.htmlSha256)) {
    return { success: false, error: RETRY_NOT_REPRODUCIBLE_MESSAGE };
  }
  let attachments: Array<{ filename: string; content: Buffer; storagePath: string }> | undefined;
  if (proof.attachmentFileName) {
    const content = proof.attachmentStoragePath
      ? await downloadRevisionLetterFile(societyId, proof.attachmentStoragePath)
      : null;
    if (!content || !proof.attachmentStoragePath || (proof.attachmentSha256 && sha256(content) !== proof.attachmentSha256)) {
      return { success: false, error: RETRY_NOT_REPRODUCIBLE_MESSAGE };
    }
    attachments = [{ filename: proof.attachmentFileName, content, storagePath: proof.attachmentStoragePath }];
  }

  let result: Awaited<ReturnType<typeof resendUncertainEmailDeliveryProof>>;
  try {
    result = await resendUncertainEmailDeliveryProof({
      proofId: proof.id,
      societyId,
      to: proof.recipientEmail,
      subject: proof.subject,
      html: proof.htmlSnapshot,
      replyTo: proof.replyTo,
      bcc: Array.isArray(proof.bcc) ? proof.bcc.filter((v): v is string => typeof v === "string") : [],
      attachments,
      // Relecture R16 (m2) : même expéditeur que l'envoi d'origine (inscrit sur la preuve).
      sender: proofSender(proof.evidence),
    });
  } catch (error) {
    result = { success: false, error: error instanceof Error ? error.message : String(error), uncertain: true };
  }

  const windowEnd = new Date(proof.sentAt.getTime() + REVISION_UNCERTAIN_RETRY_WINDOW_MS);
  if (!result.success) {
    try {
      await createAuditLog({
        societyId,
        userId,
        action: "SEND_EMAIL",
        entity: "RentRevision",
        entityId: revision.id,
        details: { type: "REVISION_NOTIFICATION", outcome: "uncertain", retryOfProofId: proof.id, error: result.error ?? null },
      });
    } catch (error) {
      console.error("[sendRevisionNotification] Journal d'audit non écrit :", error);
    }
    const windowLabel = `${formatDateFr(windowEnd)} à ${windowEnd.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" })}`;
    // Relecture R16 (m2, m3) : messages propres aux conflits d'idempotence.
    if (result.errorCode === "concurrent_idempotent_requests") {
      return {
        success: false,
        error: "Cet envoi est encore en cours de traitement par la messagerie : attendez quelques instants, puis consultez sa preuve d'envoi. Aucun second courriel n'est parti.",
      };
    }
    if (result.errorCode === "invalid_idempotent_request") {
      return {
        success: false,
        error: `La messagerie refuse la reprise : le contenu ne correspond plus à celui de l'envoi d'origine (expéditeur ou contenu modifié depuis). Aucun second courriel n'est parti. L'issue de l'envoi d'origine reste incertaine : vérifiez sa preuve d'envoi ; après le ${windowLabel}, « Renvoyer » adressera un nouvel envoi.`,
      };
    }
    return {
      success: false,
      error: `Reprise de l'envoi incertain sans réponse claire de la messagerie : l'issue reste incertaine, le courriel a pu partir. Vérifiez sa preuve d'envoi. « Renvoyer » reprend le même envoi (sans doublon) jusqu'au ${windowLabel} ; au-delà, il adressera un nouvel envoi.`,
    };
  }

  // Relecture R16 (I1), revue R17 (I-B) : plusieurs reprises simultanées, ou le webhook, peuvent
  // confirmer le même envoi. Le journal « accepté » n'est écrit que par l'appelant dont
  // l'écriture conditionnelle a fait passer la preuve de SENDING à SENT (ou dont la mise à jour
  // de la preuve a échoué : la réponse de la messagerie fait foi). TOUS les appelants passent
  // ensuite par `recordRevisionFromProofs`, qui désigne un seul gagnant pour l'enregistrement,
  // le classement du courrier et le journal d'enregistrement.
  const proofUpdateFailed = result.proofTransitioned !== true && Boolean(result.proofError);
  const confirmedHere = result.proofTransitioned === true || proofUpdateFailed;
  const warnings: string[] = [
    result.proofTransitioned === true
      ? "Envoi confirmé par la messagerie : le renvoi a repris le même envoi, le locataire ne reçoit qu'un seul courriel."
      : proofUpdateFailed
        ? "Envoi confirmé par la messagerie (le locataire ne reçoit qu'un seul courriel), mais sa preuve d'envoi n'a pas pu être mise à jour : elle reste affichée « en attente » jusqu'à la confirmation de la messagerie."
        : "Envoi confirmé par la messagerie : sa confirmation avait déjà été reçue (autre reprise simultanée ou avis de la messagerie). Le locataire ne reçoit qu'un seul courriel.",
  ];
  let recordPending = false;
  try {
    const stored = await prisma.emailDeliveryProof.findMany({
      where: { societyId, entityType: "RentRevision", entityId: revision.id, status: { in: [...RECORD_CANDIDATE_STATUSES] } },
      orderBy: { sentAt: "asc" },
      select: { id: true, sentAt: true, status: true, providerMessageId: true, attachmentStoragePath: true, evidence: true },
    });
    const proofs: RevisionProofForRecord[] = stored.map((p) =>
      p.id === proof.id && !p.providerMessageId ? { ...p, providerMessageId: result.emailId ?? "accepte" } : { ...p },
    );
    const recorded = await recordRevisionFromProofs({ societyId, userId, revision, proofs });
    if (!recorded.success) {
      warnings.push(recorded.error ?? "");
      recordPending = true;
    } else if (recorded.data?.alreadyDone) {
      warnings.push("Il était déjà enregistré sur la révision.");
    } else if (recorded.data?.concurrent) {
      warnings.push("Son enregistrement est en cours par une autre action : actualisez la page dans quelques instants.");
    } else if (recorded.data?.warning) {
      warnings.push(recorded.data.warning);
    } else if (!recorded.data?.updated && !confirmedHere) {
      warnings.push("La révision était déjà à jour.");
    }
  } catch (error) {
    console.error("[sendRevisionNotification] Renvoi accepté, enregistrement non abouti :", error);
    recordPending = true;
  }
  // Relecture R19 (m-2) : la tentative est toujours journalisée ; « accepted » seulement pour
  // l'appelant qui confirme l'envoi, « accepted_already_confirmed » sinon (webhook, autre reprise).
  {
    try {
      await createAuditLog({
        societyId,
        userId,
        action: "SEND_EMAIL",
        entity: "RentRevision",
        entityId: revision.id,
        details: {
          to: proof.recipientEmail,
          type: "REVISION_NOTIFICATION",
          outcome: confirmedHere ? "accepted" : "accepted_already_confirmed",
          retryOfProofId: proof.id,
          resendEmailId: result.emailId ?? null,
          proofUpdateFailed,
          recordPending,
        },
      });
    } catch (error) {
      console.error("[sendRevisionNotification] Journal d'audit non écrit :", error);
    }
  }
  revalidateRevisionPaths(societyId, revision.lease.id);
  if (recordPending) {
    warnings.unshift(
      "Le courriel est bien parti : ne le renvoyez pas. Son enregistrement sur la révision n'a pas abouti : utilisez « Reprendre l'enregistrement ».",
    );
  }
  return {
    success: true,
    data: {
      sent: true,
      letterStored: Boolean(attachments),
      warning: warnings.filter(Boolean).join(" "),
      ...(recordPending
        ? {
            recordPending: true,
            accepted: {
              proofId: proof.id,
              providerMessageId: result.emailId ?? null,
              sentAt: proof.sentAt.toISOString(),
              storagePath: proof.attachmentStoragePath,
            },
          }
        : {}),
    },
  };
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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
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

    const recorded = await recordRevisionFromProofs({ societyId, userId: context.userId, revision, proofs });
    if (recorded.success && recorded.data?.alreadyDone) {
      return { success: true, data: { updated: false, warning: "Cet envoi était déjà enregistré sur la révision." } };
    }
    if (recorded.success && recorded.data?.concurrent) {
      return {
        success: true,
        data: { updated: false, warning: "L'enregistrement de cet envoi est déjà en cours par une autre action : actualisez la page dans quelques instants." },
      };
    }
    return recorded;
  } catch (error) {
    return handleActionError(error, "resumeRevisionNotificationRecord", "Erreur lors de la reprise de l'enregistrement");
  }
}

/**
 * Écrit sur la révision ce que ses preuves acceptées disent et qu'elle ne reflète pas
 * (`computeRevisionRecordGap`) : date de demande (date de référence de l'envoi), nouvelle
 * demande datée, courrier envoyé ; journalisé. Partagé par « Reprendre l'enregistrement » et
 * la reprise d'un envoi incertain (« Renvoyer », relecture R15). N'envoie jamais de courriel.
 */
async function recordRevisionFromProofs(input: {
  societyId: string;
  userId: string;
  revision: RevisionLetterRecord;
  proofs: RevisionProofForRecord[];
}): Promise<ActionResult<{ updated: boolean; warning?: string; concurrent?: boolean; alreadyDone?: boolean }>> {
  const { societyId, revision, proofs } = input;
  const regime = resolveIndexationRegime(revision.lease);
  const context = { userId: input.userId };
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
  // Courrier déjà rattaché mais resté « à classer » (relecture R19) : « Reprendre
  // l'enregistrement » le classe aussi (sans doublon, `fileRevisionLetterDocumentOnce`).
  const leftToFile = !gap.fileUrl && revision.notificationFileUrl ? revision.notificationFileUrl : null;
  if (!gap.demand && !gap.fileUrl) {
    if (leftToFile) {
      const filing = await fileLetterOfRevision({ societyId, revision, path: leftToFile, proofs });
      if (filing.created) await journalLetterFiled(societyId, context.userId, revision, leftToFile);
      if (filing.warning) return { success: true, data: { updated: false, warning: filing.warning } };
      if (filing.created) {
        revalidateRevisionPaths(societyId, revision.lease.id);
        return { success: true, data: { updated: true, warning: "Courrier classé dans les documents." } };
      }
    }
    if (gap.demandConflict) return { success: false, error: gap.demandConflict };
    if (!proofs.some((p) => p.status !== "SENDING" || p.providerMessageId)) {
      return { success: false, error: "Aucun envoi accepté n'est enregistré pour cette révision" };
    }
    return { success: true, data: { updated: false } };
  }

  let updated = false;
  let claimed = false;
  let letterFiled = false;
  let datedDemandReason: string | null = null;
  let invoices: DatedDemandInvoice[] = [];
  let filingWarning: string | null = null;
  // Relecture R17 (I-B) : le courrier envoyé est classé dans la GED par cette fonction, quel
  // que soit le chemin de la confirmation (reprise, webhook puis « Reprendre l'enregistrement »).
  // Un seul appelant l'emporte : l'écriture conditionnelle de `notificationFileUrl` (encore à
  // la valeur lue) le désigne ; il classe le courrier, écrit la demande et journalise. Un appel
  // concurrent qui la perd s'arrête là, sans rien écrire (un seul document, un seul journal).
  if (gap.fileUrl) {
    const content = await downloadRevisionLetterFile(societyId, gap.fileUrl);
    if (!content) {
      // Courrier illisible : rien n'est rattaché, « Reprendre l'enregistrement » réessaiera.
      filingWarning = "Le courrier envoyé n'a pas pu être relu dans le stockage : il n'est ni rattaché à la révision ni classé dans les documents ; « Reprendre l'enregistrement » réessaiera.";
    } else {
      const claim = await prisma.rentRevision.updateMany({
        where: { id: revision.id, notificationFileUrl: revision.notificationFileUrl },
        data: { notificationFileUrl: gap.fileUrl },
      });
      if ((claim?.count ?? 0) !== 1) {
        // Relecture R19 (m-1) : l'instantané a pu vieillir ; si tout est déjà fait, le dire.
        const current = await prisma.rentRevision.findFirst({
          where: { id: revision.id },
          select: { notificationFileUrl: true, notifiedAt: true },
        });
        const done = current?.notificationFileUrl === gap.fileUrl && (!gap.demand || Boolean(current?.notifiedAt));
        return done
          ? { success: true, data: { updated: false, alreadyDone: true } }
          : { success: true, data: { updated: false, concurrent: true } };
      }
      claimed = true;
      updated = true;
      // Relecture R19 (I-1, décision « Indicateur « à classer » ») : si le classement échoue,
      // le rattachement est gardé et la révision est présentée « Courrier à classer »
      // (calculé à la lecture : courrier rattaché absent de la GED), avec « Classer le courrier ».
      const filing = await fileLetterOfRevision({ societyId, revision, path: gap.fileUrl, proofs, content });
      letterFiled = filing.created;
      filingWarning = filing.warning ?? null;
    }
  }

  try {
    if (gap.demand?.datedDemand) {
      // Nouvelle demande datée (décision B du 17/12/2026) : date de demande ET date d'effet.
      const applied = await applyDatedDemandWithRegularization(societyId, {
        revisionId: revision.id,
        leaseId: revision.lease.id,
        previousEffectiveDate: gap.demand.datedDemand.previousEffectiveDate,
        effectiveDate: gap.demand.datedDemand.effectiveDate,
        notifiedAt: gap.demand.notifiedAt,
        proofId: gap.demand.proofId,
        newRentHT: revision.newRentHT,
      });
      if (applied.written) {
        updated = true;
        invoices = applied.invoices;
      } else if (!(await demandAlreadyRecorded(revision.id, gap.demand.notifiedAt))) {
        datedDemandReason = applied.reason ?? "La révision a changé depuis l'envoi.";
      }
    } else if (gap.demand) {
      const written = await prisma.rentRevision.updateMany({
        where: { id: revision.id, notifiedAt: null },
        data: { notifiedAt: gap.demand.notifiedAt, notificationProofId: gap.demand.proofId },
      });
      if ((written?.count ?? 0) > 0) updated = true;
    }
    if (leftToFile && gap.demand) {
      const filing = await fileLetterOfRevision({ societyId, revision, path: leftToFile, proofs });
      letterFiled = letterFiled || filing.created;
      filingWarning = filing.warning ?? filingWarning;
    }
  } catch (error) {
    // Relecture R19 (F2) : l'avertissement du classement remonte avec l'échec de la demande.
    console.error("[recordRevisionFromProofs] Demande non enregistrée :", error);
    if (claimed || letterFiled) {
      try {
        await createAuditLog({
          societyId,
          userId: context.userId,
          action: "UPDATE",
          entity: "RentRevision",
          entityId: revision.id,
          details: {
            action: "resume_notification_record",
            leaseId: revision.lease.id,
            notificationFileUrl: claimed ? gap.fileUrl ?? null : null,
            letterFiled,
            demandError: error instanceof Error ? error.message : String(error),
          },
        });
      } catch (auditError) {
        console.error("[recordRevisionFromProofs] Journal d'audit non écrit :", auditError);
      }
      revalidateRevisionPaths(societyId, revision.lease.id);
    }
    return {
      success: false,
      error: [
        "L'enregistrement de la demande sur la révision n'a pas abouti (erreur technique) : utilisez « Reprendre l'enregistrement ».",
        filingWarning,
      ]
        .filter(Boolean)
        .join(" "),
    };
  }
  // Rien d'écrit (demande enregistrée entre-temps par un autre appel) : aucun journal.
  if (!updated && !datedDemandReason && !letterFiled) {
    return { success: true, data: { updated: false, ...(filingWarning ? { warning: filingWarning } : {}) } };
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
      // Relecture R19 (m-3) : chemin inscrit seulement s'il a été rattaché par cet appel.
      notificationFileUrl: claimed ? gap.fileUrl ?? null : null,
      letterFiled,
      letterToFile: Boolean(filingWarning) && (claimed || Boolean(leftToFile)),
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
              invoicesToRegularize: invoices.map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber, gapTTC: i.gapTTC })),
            },
          }
        : {}),
    },
  });
  revalidateRevisionPaths(societyId, revision.lease.id);
  const warning = datedDemandReason
    ? `Nouvelle demande datée non enregistrée : ${datedDemandReason}`
    : gap.demand?.datedDemand
      ? [
          `Nouvelle demande datée enregistrée : la révision prend effet le ${formatDateFr(gap.demand.datedDemand.effectiveDate)}.`,
          datedDemandRegularizationMessage(invoices, gap.demand.datedDemand),
        ]
          .filter(Boolean)
          .join(" ")
      : gap.demandConflict;
  const allWarnings = [warning, filingWarning].filter(Boolean).join(" ");
  return { success: true, data: { updated, ...(allWarnings ? { warning: allWarnings } : {}) } };
}

/** Message de l'état « Courrier à classer » (relecture R19). */
const LETTER_TO_FILE_WARNING =
  "Le courrier envoyé est rattaché à la révision mais n'a pas pu être classé dans les documents : la révision affiche « Courrier à classer dans les documents » ; utilisez « Classer le courrier ».";

/**
 * Classe le courrier rattaché à une révision s'il n'est pas déjà dans la GED (relecture R19) :
 * contrôle d'abord la GED (aucune relecture du PDF si déjà classé), puis relit le PDF (taille)
 * et classe sans doublon (`fileRevisionLetterDocumentOnce` : verrou sur le chemin). N'écrit
 * jamais `notificationFileUrl`. Toute panne est rendue en avertissement, jamais levée.
 */
async function fileLetterOfRevision(input: {
  societyId: string;
  revision: RevisionLetterRecord;
  path: string;
  proofs: RevisionProofForRecord[];
  content?: Buffer;
}): Promise<{ created: boolean; warning?: string }> {
  const { societyId, revision, path } = input;
  if (!path.startsWith(revisionLetterStoragePrefix(societyId))) return { created: false };
  try {
    // Un document à la corbeille ne compte pas (relecture R20).
    const existing = await prisma.document.findFirst({ where: { societyId, storagePath: path, deletedAt: null }, select: { id: true } });
    if (existing) return { created: false };
    const content = input.content ?? (await downloadRevisionLetterFile(societyId, path));
    if (!content) {
      return {
        created: false,
        warning: "Le courrier rattaché à la révision n'a pas pu être relu dans le stockage : il reste à classer dans les documents ; réessayez « Classer le courrier » plus tard.",
      };
    }
    const letterProof = [...input.proofs].reverse().find((p) => p.attachmentStoragePath === path) ?? null;
    const evidence = (letterProof?.evidence ?? {}) as Record<string, unknown>;
    const fileName =
      typeof evidence.pdfFileName === "string" && evidence.pdfFileName ? evidence.pdfFileName : (path.split("/").pop() ?? "courrier-revision.pdf");
    const sentOn = letterProof ? (proofReferenceDate(letterProof.evidence) ?? letterProof.sentAt) : null;
    const filed = await fileRevisionLetterDocumentOnce({
      societyId,
      leaseId: revision.lease.id,
      tenantId: revision.lease.tenantId,
      fileName,
      storagePath: path,
      fileSize: content.length,
      description: sentOn ? `Courrier de révision de loyer envoyé par email le ${formatDateFr(sentOn)}` : "Courrier de révision de loyer envoyé par email",
    });
    return { created: filed.created };
  } catch (error) {
    console.error("[recordRevisionFromProofs] Courrier non classé dans les documents :", error);
    return { created: false, warning: LETTER_TO_FILE_WARNING };
  }
}

async function journalLetterFiled(societyId: string, userId: string, revision: RevisionLetterRecord, path: string) {
  try {
    await createAuditLog({
      societyId,
      userId,
      action: "UPDATE",
      entity: "RentRevision",
      entityId: revision.id,
      details: { action: "file_revision_letter", leaseId: revision.lease.id, storagePath: path },
    });
  } catch (error) {
    console.error("[fileRevisionLetter] Journal d'audit non écrit :", error);
  }
}

/**
 * « Classer le courrier » (décision « Indicateur « à classer » » de l'utilisateur du 17/12/2026,
 * relecture R19) : classe dans la GED le courrier rattaché à la révision (`notificationFileUrl`)
 * s'il n'y est pas encore. Sans doublon (verrou sur le chemin) ; n'envoie aucun courriel et ne
 * modifie ni la demande ni le rattachement.
 */
export async function fileRevisionLetter(
  societyId: string,
  revisionId: string,
): Promise<ActionResult<{ filed: boolean; warning?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
    const revision = await loadRevisionLetterRecord(societyId, revisionId);
    if (!revision) return { success: false, error: "Révision introuvable" };
    const path = revision.notificationFileUrl;
    if (!path || !path.startsWith(revisionLetterStoragePrefix(societyId))) {
      return { success: false, error: "Aucun courrier envoyé n'est rattaché à cette révision." };
    }
    const proofs = await prisma.emailDeliveryProof.findMany({
      where: { societyId, entityType: "RentRevision", entityId: revision.id, attachmentStoragePath: path },
      orderBy: { sentAt: "asc" },
      select: { id: true, sentAt: true, status: true, providerMessageId: true, attachmentStoragePath: true, evidence: true },
    });
    const filing = await fileLetterOfRevision({ societyId, revision, path, proofs: proofs.map((p) => ({ ...p })) });
    if (filing.warning) return { success: false, error: filing.warning };
    if (filing.created) await journalLetterFiled(societyId, context.userId, revision, path);
    revalidateRevisionPaths(societyId, revision.lease.id);
    return {
      success: true,
      data: filing.created ? { filed: true } : { filed: false, warning: "Ce courrier était déjà classé dans les documents." },
    };
  } catch (error) {
    return handleActionError(error, "fileRevisionLetter", "Erreur lors du classement du courrier");
  }
}

/** La demande datée de `notifiedAt` est-elle déjà enregistrée (par un appel concurrent) ? */
async function demandAlreadyRecorded(revisionId: string, notifiedAt: Date): Promise<boolean> {
  const current = await prisma.rentRevision.findFirst({ where: { id: revisionId }, select: { notifiedAt: true } });
  return Boolean(current?.notifiedAt && current.notifiedAt.getTime() === notifiedAt.getTime());
}
