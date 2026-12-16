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
  loadRevisionLetterRecord,
  removeRevisionLetter,
  storeRevisionLetter,
} from "@/lib/revision-letter-server";
import { consumeEmailQuota } from "@/lib/email-quota";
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
        ...(parsed.data.notificationProofId ? { notificationProofId: parsed.data.notificationProofId } : {}),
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
 * Notifie le locataire d'une révision de loyer par email avec le courrier
 * PDF joint (M8). Possible dès la proposition.
 * - Valeur de demande (A535) : en habitation et dans les régimes sans forme imposée,
 *   le premier envoi fixe `notifiedAt` et la preuve d'envoi (`notificationProofId`) ;
 *   en révision triennale le courriel est informatif (`isEmailNotificationADemand`) :
 *   il ne fixe jamais la date de demande, saisie par « Marquer notifiée ».
 * - Cohérence (A536) : un premier envoi qui vaudrait demande APRÈS la date d'effet d'une
 *   révision validée est refusé avant tout envoi (`notificationAfterEffectError`).
 * - Archive propre à l'envoi (A537) : le courrier est déposé AVANT l'envoi sous un chemin
 *   unique, sans remplacement, et ce chemin est inscrit sur la preuve dès sa création ;
 *   un envoi refusé par la messagerie retire son dépôt. `notificationFileUrl` pointe sur
 *   le dernier courrier envoyé ; chaque preuve garde le sien.
 * - Envoi accepté = envoyé (A538) : aucune étape postérieure ne transforme le résultat en
 *   échec. Si l'enregistrement sur la révision échoue, la réponse le signale
 *   (`recordPending`) et `resumeRevisionNotificationRecord` le reprend depuis les preuves,
 *   sans renvoyer de courriel.
 */
export async function sendRevisionNotification(
  societyId: string,
  revisionId: string
): Promise<ActionResult<{ sent: true; letterStored: boolean; recordPending?: boolean; warning?: string }>> {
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
    const emailIsDemand = isEmailNotificationADemand(regime);
    const setsDemand = emailIsDemand && !revision.notifiedAt;
    if (setsDemand) {
      const afterEffect = notificationAfterEffectError({
        regime,
        status: revision.status,
        effectiveDate: revision.effectiveDate,
        notifiedAt: now,
      });
      if (afterEffect) return { success: false, error: afterEffect };
    }

    const letter = await buildRevisionLetterDataWithLogo(revision, now);
    const { renderRevisionLetterPdf, revisionLetterFileName } = await import("@/lib/revision-letter-pdf");
    const pdfBuffer = await renderRevisionLetterPdf(letter);
    const fileName = revisionLetterFileName(letter);
    const society = revision.lease.society;

    const emailQuotaError = await consumeEmailQuota(societyId);
    if (emailQuotaError) return { success: false, error: emailQuotaError };

    // A537 : archive propre à cet envoi, déposée avant l'envoi (non bloquant si absente).
    const stored = await storeRevisionLetter({
      societyId,
      leaseId: revision.lease.id,
      tenantId: revision.lease.tenantId,
      fileName,
      buffer: pdfBuffer,
      description: `Courrier de révision de loyer (effet au ${letter.effectiveDate.toLocaleDateString("fr-FR")}) envoyé par email le ${now.toLocaleDateString("fr-FR")}`,
    });
    const storagePath = stored?.storagePath ?? null;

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
          sentById: context.userId,
          entityType: "RentRevision",
          entityId: revision.id,
          tenantId: revision.lease.tenantId,
          leaseId: revision.lease.id,
          recipientName: letter.tenant.name,
          evidence: {
            type: "REVISION_NOTIFICATION",
            regime: letter.regime,
            effectiveDate: letter.effectiveDate.toISOString(),
            pdfFileName: fileName,
            letterStoragePath: storagePath,
            // A535 : ce courriel vaut-il demande de révision ?
            isDemand: emailIsDemand,
          },
        },
      });
    } catch (error) {
      result = { success: false, error: error instanceof Error ? error.message : String(error) };
    }

    if (!result.success) {
      if (stored) {
        await removeRevisionLetter(societyId, stored).catch((error) =>
          console.error("[sendRevisionNotification] Retrait du courrier non envoyé impossible :", error),
        );
      }
      return { success: false, error: `Envoi échoué : ${result.error ?? "erreur inconnue"}` };
    }

    // ── Envoi accepté : plus aucun échec présenté comme « à renvoyer » (A538). ──
    const revisionUpdate: Prisma.RentRevisionUpdateInput = {};
    // Première notification valant demande = date de la demande (les renvois ne la décalent pas).
    if (setsDemand) {
      revisionUpdate.notifiedAt = now;
      revisionUpdate.notificationProofId = result.proofId ?? null;
    }
    if (storagePath) revisionUpdate.notificationFileUrl = storagePath;
    let recordPending = false;
    if (Object.keys(revisionUpdate).length > 0) {
      try {
        await prisma.rentRevision.update({ where: { id: revision.id }, data: revisionUpdate });
      } catch (error) {
        console.error("[sendRevisionNotification] Courriel envoyé, enregistrement sur la révision impossible :", error);
        recordPending = true;
      }
    }

    try {
      await createAuditLog({
        societyId,
        userId: context.userId,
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
          recordPending,
        },
      });
    } catch (error) {
      console.error("[sendRevisionNotification] Journal d'audit non écrit :", error);
    }

    revalidateRevisionPaths(societyId, revision.lease.id);
    return {
      success: true,
      data: {
        sent: true,
        letterStored: Boolean(storagePath),
        ...(recordPending
          ? {
              recordPending: true,
              warning:
                "Le courriel est bien parti : ne le renvoyez pas. Son enregistrement sur la révision (date de notification, courrier envoyé) n'a pas abouti : utilisez « Reprendre l'enregistrement ».",
            }
          : {}),
      },
    };
  } catch (error) {
    return handleActionError(error, "sendRevisionNotification", "Erreur lors de l'envoi de la notification");
  }
}

/**
 * Reprend l'enregistrement d'un envoi déjà accepté (A538), SANS renvoyer de courriel :
 * relit les preuves d'envoi de la révision (courriels acceptés par la messagerie, ni en
 * échec ni en cours) et en déduit
 * - la date de demande, si elle manque et si le courriel vaut demande pour ce régime
 *   (première preuve ; contrôle A536 de cohérence avec la date d'effet) ;
 * - le dernier courrier envoyé (`notificationFileUrl`), chemin propre à sa preuve.
 * Idempotente : sans écart, rien n'est écrit.
 */
export async function resumeRevisionNotificationRecord(
  societyId: string,
  revisionId: string
): Promise<ActionResult<{ updated: boolean }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    const revision = await loadRevisionLetterRecord(societyId, revisionId);
    if (!revision) return { success: false, error: "Révision introuvable" };

    const proofs = await prisma.emailDeliveryProof.findMany({
      where: {
        societyId,
        entityType: "RentRevision",
        entityId: revision.id,
        status: { notIn: ["FAILED", "SENDING"] },
      },
      orderBy: { sentAt: "asc" },
      select: { id: true, sentAt: true, status: true, attachmentStoragePath: true },
    });
    if (proofs.length === 0) {
      return { success: false, error: "Aucun envoi accepté n'est enregistré pour cette révision" };
    }

    const regime = resolveIndexationRegime(revision.lease);
    const data: Prisma.RentRevisionUpdateInput = {};
    if (!revision.notifiedAt && isEmailNotificationADemand(regime)) {
      const first = proofs[0];
      const afterEffect = notificationAfterEffectError({
        regime,
        status: revision.status,
        effectiveDate: revision.effectiveDate,
        notifiedAt: first.sentAt,
      });
      if (afterEffect) return { success: false, error: afterEffect };
      data.notifiedAt = first.sentAt;
      data.notificationProofId = first.id;
    }
    const lastPath = [...proofs].reverse().find((p) => p.attachmentStoragePath)?.attachmentStoragePath ?? null;
    if (lastPath && lastPath !== revision.notificationFileUrl) data.notificationFileUrl = lastPath;

    if (Object.keys(data).length === 0) return { success: true, data: { updated: false } };
    await prisma.rentRevision.update({ where: { id: revision.id }, data });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "RentRevision",
      entityId: revision.id,
      details: {
        action: "resume_notification_record",
        leaseId: revision.lease.id,
        notifiedAt: data.notifiedAt instanceof Date ? data.notifiedAt.toISOString() : null,
        notificationFileUrl: typeof data.notificationFileUrl === "string" ? data.notificationFileUrl : null,
      },
    });
    revalidateRevisionPaths(societyId, revision.lease.id);
    return { success: true, data: { updated: true } };
  } catch (error) {
    return handleActionError(error, "resumeRevisionNotificationRecord", "Erreur lors de la reprise de l'enregistrement");
  }
}
