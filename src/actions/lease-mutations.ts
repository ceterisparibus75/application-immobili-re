"use server";

import { prisma } from "@/lib/prisma";
import { createLeaseWithService, LeaseCreationError } from "@/lib/lease-creation";
import { isTransferDue } from "@/lib/lease-tenant-transfer";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { assertContactInSociety, assertLeaseTemplateInSociety } from "@/lib/society-ownership";
import {
  createLeaseSchema,
  updateLeaseSchema,
  transferLeaseTenantSchema,
  createRentStepsSchema,
  updateRentStepSchema,
  type CreateLeaseInput,
  type UpdateLeaseInput,
  type TransferLeaseTenantInput,
  type CreateRentStepsInput,
  getIndexationClauseIssues,
} from "@/validations/lease";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { formatTenantName } from "@/actions/lease-shared";
import { getLeaseLegalIssues } from "@/validations/lease-legal";
import { normalizeIsFurnished } from "@/lib/lease-furnished";
import { LEASE_TERMINATION_VIA_EXIT_ERROR } from "@/lib/lease-exit";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { legalEventResolutionFields } from "@/lib/legal-event-status";
import { hasUnconfirmedSignatureSend, TRASH_BLOCKED_BY_SIGNATURE_MESSAGE } from "@/lib/signature-transitions";

/** Champs loyer / indexation dont l'audit trace l'avant/après (I14). */
const TRACKED_LEASE_FIELDS = [
  "isFurnished",
  "baseRentHT",
  "currentRentHT",
  "indexType",
  "baseIndexValue",
  "baseIndexQuarter",
  "indexationRegime",
  "revisionFrequency",
  "revisionDateBasis",
  "revisionCustomMonth",
  "revisionCustomDay",
  "fixedAnnualIndexationRate",
  "fixedRateMode",
  "tenantIsSme",
  "comparisonIndexMode",
  "indexationUpOnly",
  "indexationFloorPct",
  "indexationCapPct",
  "startDate",
  "entryDate",
  "status",
] as const;

function serializeAuditValue(value: unknown): unknown {
  return value instanceof Date ? value.toISOString() : (value ?? null);
}

function diffTrackedLeaseFields(
  before: { [K in (typeof TRACKED_LEASE_FIELDS)[number]]?: unknown },
  after: Record<string, unknown>,
): Record<string, { before: unknown; after: unknown }> {
  const changes: Record<string, { before: unknown; after: unknown }> = {};
  for (const field of TRACKED_LEASE_FIELDS) {
    if (!(field in after)) continue;
    const prev = serializeAuditValue(before[field]);
    const next = serializeAuditValue(after[field]);
    if (prev !== next) changes[field] = { before: prev, after: next };
  }
  return changes;
}

/** Forme juridique du bailleur (durée minimale des baux d'habitation, art. 10). */
/** Forme juridique et qualité du bailleur (durée minimale d'un bail vide, art. 10). */
async function getLandlordForLegalChecks(
  societyId: string,
): Promise<{ landlordLegalForm: string | null; landlordNaturalPerson: boolean | null }> {
  const society = await prisma.society.findFirst({
    where: { id: societyId },
    select: { legalForm: true, naturalPersonLessor: true },
  });
  return { landlordLegalForm: society?.legalForm ?? null, landlordNaturalPerson: society?.naturalPersonLessor ?? null };
}

/**
 * Bail rapide : lots existants (le premier est le lot principal), locataire
 * existant. Les règles de création (abonnement, contrôles légaux, dates,
 * verrou et disponibilité des lots, transaction, audit) sont celles du
 * service commun `src/lib/lease-creation.ts` (A210 à A213).
 */
export async function createLease(
  societyId: string,
  input: CreateLeaseInput
): Promise<ActionResult<{ id: string; warnings: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

    const parsed = createLeaseSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const data = parsed.data;

    // Anti-IDOR : contact gestionnaire et modèle de bail doivent appartenir à la société.
    await assertContactInSociety(societyId, data.managingContactId);
    await assertLeaseTemplateInSociety(societyId, data.leaseTemplateId);

    const [primaryLotId, ...secondaryLotIds] = data.lotIds;
    const result = await createLeaseWithService({
      societyId,
      actorUserId: context.userId,
      source: "BAIL_RAPIDE",
      primaryLot: { existingId: primaryLotId },
      secondaryLotIds,
      allowMultiBuilding: data.allowMultiBuilding ?? false,
      tenant: { existingId: data.tenantId },
      terms: {
        leaseType: data.leaseType,
        destination: data.destination ?? null,
        leaseTemplateId: data.leaseTemplateId ?? null,
        startDate: data.startDate,
        durationMonths: data.durationMonths,
        baseRentHT: data.baseRentHT,
        depositAmount: data.depositAmount,
        paymentFrequency: data.paymentFrequency,
        billingTerm: data.billingTerm ?? "A_ECHOIR",
        vatApplicable: data.vatApplicable,
        vatRate: data.vatRate,
        indexType: data.indexType ?? null,
        baseIndexValue: data.baseIndexValue ?? null,
        baseIndexQuarter: data.baseIndexQuarter ?? null,
        indexationRegime: data.indexationRegime ?? null,
        tenantIsSme: data.tenantIsSme ?? false,
        comparisonIndexMode: data.comparisonIndexMode ?? null,
        indexationUpOnly: data.indexationUpOnly ?? false,
        indexationFloorPct: data.indexationFloorPct ?? null,
        indexationCapPct: data.indexationCapPct ?? null,
        revisionFrequency: data.revisionFrequency,
        revisionDateBasis: data.revisionDateBasis ?? "DATE_SIGNATURE",
        revisionCustomMonth: data.revisionCustomMonth ?? null,
        revisionCustomDay: data.revisionCustomDay ?? null,
        fixedAnnualIndexationRate: data.fixedAnnualIndexationRate ?? null,
        fixedRateMode: data.fixedRateMode ?? "PAR_REVISION",
        isFurnished: data.isFurnished ?? null,
        billingAnchorMonth: data.billingAnchorMonth ?? null,
        billingAnchorDay: data.billingAnchorDay ?? null,
        rentFreeMonths: data.rentFreeMonths,
        entryFee: data.entryFee,
        tenantWorksClauses: data.tenantWorksClauses ?? null,
        isThirdPartyManaged: data.isThirdPartyManaged ?? false,
        managingContactId: data.managingContactId ?? null,
        managementFeeType: data.managementFeeType ?? null,
        managementFeeValue: data.managementFeeValue ?? null,
        managementFeeBasis: data.managementFeeBasis ?? null,
        managementFeeVatRate: data.managementFeeVatRate ?? null,
      },
    });

    revalidatePath("/baux");
    revalidateSocietyAnalytics(societyId);
    for (const buildingId of result.buildingIds) {
      revalidatePath(`/patrimoine/immeubles/${buildingId}`);
    }
    revalidatePath(`/locataires/${data.tenantId}`);

    return { success: true, data: { id: result.leaseId, warnings: result.warnings } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifié" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    if (error instanceof LeaseCreationError) {
      return { success: false, error: error.message };
    }
    console.error("[createLease]", error);
    return { success: false, error: "Erreur lors de la création du bail" };
  }
}

/** Champs soumis aux contrôles légaux B10. */
const LEGAL_LEASE_FIELDS = [
  "leaseType",
  "baseRentHT",
  "depositAmount",
  "durationMonths",
  "paymentFrequency",
  "billingTerm",
  "vatApplicable",
  "isFurnished",
] as const;

export async function updateLease(
  societyId: string,
  input: UpdateLeaseInput
): Promise<ActionResult<{ warnings: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

    const parsed = updateLeaseSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, entryDate, exitDate, startDate, endDate, ...data } = parsed.data;

    const existing = await prisma.lease.findFirst({
      where: { id, societyId, deletedAt: null },
    });
    if (!existing) return { success: false, error: "Bail introuvable" };

    // La résiliation passe exclusivement par la sortie du locataire
    // (recordLeaseExit, lease-exit.ts) : prorata final, dépôt de garantie,
    // solde de tout compte. Jamais par un simple changement de statut.
    if (data.status === "RESILIE" && existing.status !== "RESILIE") {
      return { success: false, error: LEASE_TERMINATION_VIA_EXIT_ERROR };
    }

    // Anti-IDOR : contact gestionnaire de la société uniquement.
    await assertContactInSociety(societyId, data.managingContactId);

    // M11 : contrôles croisés de la clause sur les valeurs fusionnées.
    const clauseIssues = getIndexationClauseIssues({
      leaseType: data.leaseType ?? existing.leaseType,
      indexType: data.indexType !== undefined ? data.indexType : existing.indexType,
      indexationRegime: data.indexationRegime !== undefined ? data.indexationRegime : existing.indexationRegime,
      revisionFrequency: data.revisionFrequency ?? existing.revisionFrequency,
      revisionDateBasis: data.revisionDateBasis !== undefined ? data.revisionDateBasis : existing.revisionDateBasis,
      revisionCustomMonth: data.revisionCustomMonth !== undefined ? data.revisionCustomMonth : existing.revisionCustomMonth,
      revisionCustomDay: data.revisionCustomDay !== undefined ? data.revisionCustomDay : existing.revisionCustomDay,
      indexationFloorPct: data.indexationFloorPct !== undefined ? data.indexationFloorPct : existing.indexationFloorPct,
      indexationCapPct: data.indexationCapPct !== undefined ? data.indexationCapPct : existing.indexationCapPct,
    });
    if (clauseIssues.length > 0) return { success: false, error: clauseIssues.join(", ") };

    // B10 : contrôles légaux sur les valeurs fusionnées, seulement si un champ
    // concerné est modifié. Une anomalie déjà présente avant la modification
    // (bail ancien) n'est qu'un avertissement : elle ne bloque pas l'édition.
    let legalWarnings: string[] = [];
    if (LEGAL_LEASE_FIELDS.some((field) => data[field] !== undefined)) {
      const landlord = await getLandlordForLegalChecks(societyId);
      const before = getLeaseLegalIssues({
        leaseType: existing.leaseType,
        baseRentHT: existing.baseRentHT,
        depositAmount: existing.depositAmount,
        durationMonths: existing.durationMonths,
        paymentFrequency: existing.paymentFrequency,
        billingTerm: existing.billingTerm,
        vatApplicable: existing.vatApplicable,
        isFurnished: existing.isFurnished,
        ...landlord,
      });
      const after = getLeaseLegalIssues({
        leaseType: data.leaseType ?? existing.leaseType,
        baseRentHT: data.baseRentHT ?? existing.baseRentHT,
        depositAmount: data.depositAmount ?? existing.depositAmount,
        durationMonths: data.durationMonths ?? existing.durationMonths,
        paymentFrequency: data.paymentFrequency ?? existing.paymentFrequency,
        billingTerm: data.billingTerm ?? existing.billingTerm,
        vatApplicable: data.vatApplicable ?? existing.vatApplicable,
        isFurnished: data.isFurnished !== undefined ? data.isFurnished : existing.isFurnished,
        ...landlord,
      });
      // Comparaison par code : un montant modifié ne rend pas « nouvelle » une anomalie ancienne.
      const newErrors = after.errors.filter((_, i) => !before.errorCodes.includes(after.errorCodes[i]));
      if (newErrors.length > 0) return { success: false, error: newErrors.join(" ") };
      legalWarnings = [
        ...after.warnings,
        ...after.errors.map((message) => `Anomalie existante à corriger : ${message}`),
      ];
    }

    const updateData: Record<string, unknown> = { ...data };
    // « Logement meublé » : seulement pour une colocation ou une sous-location (null sinon).
    if (data.isFurnished !== undefined || data.leaseType !== undefined) {
      updateData.isFurnished = normalizeIsFurnished(
        data.leaseType ?? existing.leaseType,
        data.isFurnished !== undefined ? data.isFurnished : existing.isFurnished,
      );
    }
    if (entryDate !== undefined) updateData.entryDate = entryDate ? new Date(entryDate) : null;
    if (exitDate !== undefined) updateData.exitDate = exitDate ? new Date(exitDate) : null;
    if (startDate !== undefined && startDate) updateData.startDate = new Date(startDate);
    if (endDate !== undefined && endDate) updateData.endDate = new Date(endDate);

    await prisma.lease.update({ where: { id }, data: updateData });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Lease",
      entityId: id,
      details: {
        updatedFields: Object.keys(parsed.data),
        // I14 : valeurs avant/après des champs loyer et indexation.
        changes: diffTrackedLeaseFields(existing, updateData),
      },
    });

    revalidatePath("/baux");
    revalidatePath(`/baux/${id}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { warnings: legalWarnings } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifié" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[updateLease]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function transferLeaseTenant(
  societyId: string,
  input: TransferLeaseTenantInput
): Promise<ActionResult<{ oldTenantId: string; newTenantId: string; scheduled: boolean }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

    const parsed = transferLeaseTenantSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const {
      leaseId,
      newTenantId,
      effectiveDate,
      transferType,
      transferReason,
      transferDocumentId,
    } = parsed.data;
    const effectiveAt = new Date(effectiveDate);
    if (Number.isNaN(effectiveAt.getTime())) {
      return { success: false, error: "Date d'effet invalide" };
    }

    const lease = await prisma.lease.findFirst({
      where: { id: leaseId, societyId, deletedAt: null },
      select: {
        id: true,
        tenantId: true,
        status: true,
        startDate: true,
        endDate: true,
        tenant: {
          select: {
            entityType: true,
            companyName: true,
            firstName: true,
            lastName: true,
          },
        },
      },
    });
    if (!lease) return { success: false, error: "Bail introuvable" };
    if (lease.status === "RESILIE") {
      return { success: false, error: "Impossible de changer le locataire d'un bail résilié" };
    }
    if (lease.tenantId === newTenantId) {
      return { success: false, error: "Le nouveau locataire est déjà titulaire du bail" };
    }
    if (effectiveAt < lease.startDate) {
      return { success: false, error: "La date d'effet ne peut pas précéder le début du bail" };
    }
    if (lease.endDate && effectiveAt > lease.endDate) {
      return { success: false, error: "La date d'effet ne peut pas dépasser la fin du bail" };
    }

    const newTenant = await prisma.tenant.findFirst({
      where: { id: newTenantId, societyId, deletedAt: null, isActive: true },
      select: {
        id: true,
        entityType: true,
        companyName: true,
        firstName: true,
        lastName: true,
      },
    });
    if (!newTenant) return { success: false, error: "Nouveau locataire introuvable ou inactif" };

    if (transferDocumentId) {
      const document = await prisma.document.findFirst({
        where: { id: transferDocumentId, societyId, deletedAt: null },
        select: { id: true },
      });
      if (!document) return { success: false, error: "Document de cession introuvable" };
    }

    const oldTenantId = lease.tenantId;
    const oldTenantName = formatTenantName(lease.tenant);
    const newTenantName = formatTenantName(newTenant);

    await prisma.$transaction(async (tx) => {
      const activeHistory = await tx.leaseTenantHistory.findFirst({
        where: { societyId, leaseId, endDate: null },
        orderBy: { startDate: "desc" },
        select: { id: true, startDate: true, tenantId: true },
      });

      if (activeHistory) {
        if (effectiveAt < activeHistory.startDate) {
          throw new Error("TRANSFER_DATE_BEFORE_ACTIVE_HOLDER");
        }
        await tx.leaseTenantHistory.update({
          where: { id: activeHistory.id },
          data: { endDate: effectiveAt },
        });
      } else {
        await tx.leaseTenantHistory.create({
          data: {
            societyId,
            leaseId,
            tenantId: oldTenantId,
            startDate: lease.startDate,
            endDate: effectiveAt,
          },
        });
      }

      await tx.leaseTenantHistory.create({
        data: {
          societyId,
          leaseId,
          tenantId: newTenantId,
          startDate: effectiveAt,
          transferType,
          transferReason: transferReason || null,
          transferDocumentId: transferDocumentId || null,
        },
      });

      // A88 : le titulaire courant n'est remplacé qu'à la date d'effet. Un
      // transfert à effet futur reste programmé dans l'historique ; la tâche
      // quotidienne `lease-alerts` l'applique le jour venu
      // (`applyDueTenantTransfers`) et la facturation lit l'historique.
      if (isTransferDue(effectiveAt)) {
        await tx.lease.update({
          where: { id: leaseId },
          data: { tenantId: newTenantId },
        });
      }

      await tx.legalEvent.create({
        data: {
          societyId,
          leaseId,
          type: "CESSION",
          title: `Changement de locataire : ${oldTenantName} → ${newTenantName}`,
          description: transferReason || null,
          eventDate: effectiveAt,
          status: "RESOLU",
          ...legalEventResolutionFields("RESOLU"),
        },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Lease",
      entityId: leaseId,
      details: {
        action: "TRANSFER_TENANT",
        oldTenantId,
        newTenantId,
        effectiveDate,
        transferType,
      },
    });

    revalidatePath("/baux");
    revalidatePath(`/baux/${leaseId}`);
    revalidatePath(`/locataires/${oldTenantId}`);
    revalidatePath(`/locataires/${newTenantId}`);
    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { oldTenantId, newTenantId, scheduled: !isTransferDue(effectiveAt) } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifié" };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    if (error instanceof Error && error.message === "TRANSFER_DATE_BEFORE_ACTIVE_HOLDER") {
      return {
        success: false,
        error: "La date d'effet ne peut pas précéder le titulaire actuel",
      };
    }
    console.error("[transferLeaseTenant]", error);
    return { success: false, error: "Erreur lors du changement de locataire" };
  }
}

export async function deleteLease(
  societyId: string,
  leaseId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "baux", permission: "delete" });

    const lease = await prisma.lease.findFirst({
      where: { id: leaseId, societyId, deletedAt: null },
      select: { id: true, status: true, lotId: true, leaseLots: { select: { lotId: true } } },
    });
    if (!lease) return { success: false, error: "Bail introuvable" };

    if (lease.status === "EN_COURS") {
      return {
        success: false,
        error: "Impossible de supprimer un bail en cours. Résiliez-le d'abord.",
      };
    }

    const lotIds = lease.leaseLots.map((ll) => ll.lotId);

    // Relecture R13 : refus si un envoi en signature attend la confirmation de
    // DocuSign, contrôlé sous le verrou de ligne pris aussi par la réservation.
    const blocked = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Lease" WHERE id = ${leaseId} AND "societyId" = ${societyId} FOR NO KEY UPDATE`;
      if (await hasUnconfirmedSignatureSend(tx, { leaseId })) return true;
      await tx.lease.update({
        where: { id: leaseId },
        data: {
          deletedAt: new Date(),
          deletedBy: context.userId,
          archivedReason: "Suppression utilisateur",
        },
      });
      return false;
    });
    if (blocked) return { success: false, error: TRASH_BLOCKED_BY_SIGNATURE_MESSAGE };

    // Remettre chaque lot en vacant s'il n'a plus de bail actif
    for (const lotId of lotIds) {
      const remainingActive = await prisma.leaseLot.count({
        where: { lotId, lease: { status: "EN_COURS", deletedAt: null } },
      });
      if (remainingActive === 0) {
        await prisma.lot.update({
          where: { id: lotId },
          data: { status: "VACANT" },
        });
      }
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Lease",
      entityId: leaseId,
    });

    revalidatePath("/baux");
    revalidatePath(`/patrimoine/immeubles`);
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteLease]", error);
    return { success: false, error: "Erreur lors de la suppression du bail" };
  }
}

export async function createRentSteps(
  societyId: string,
  input: CreateRentStepsInput
): Promise<ActionResult<{ count: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

    const parsed = createRentStepsSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const { leaseId, steps } = parsed.data;

    // Vérifier que le bail appartient à la société
    const lease = await prisma.lease.findFirst({
      where: { id: leaseId, societyId, deletedAt: null },
      select: { id: true, startDate: true, endDate: true },
    });
    if (!lease) return { success: false, error: "Bail introuvable" };

    // Vérifier que les paliers respectent la période du bail
    const leaseStart = new Date(lease.startDate);
    const leaseEnd = lease.endDate ? new Date(lease.endDate) : null;
    const sorted = [...steps].sort((a, b) => a.startDate.localeCompare(b.startDate));

    for (const step of sorted) {
      const stepStart = new Date(step.startDate);
      const stepEnd = step.endDate ? new Date(step.endDate) : null;

      if (stepStart < leaseStart) {
        return {
          success: false,
          error: `Le palier "${step.label}" commence avant le début du bail (${leaseStart.toLocaleDateString("fr-FR")})`,
        };
      }
      if (leaseEnd && stepStart > leaseEnd) {
        return {
          success: false,
          error: `Le palier "${step.label}" commence après la fin du bail (${leaseEnd.toLocaleDateString("fr-FR")})`,
        };
      }
      if (leaseEnd && stepEnd && stepEnd > leaseEnd) {
        return {
          success: false,
          error: `Le palier "${step.label}" se termine après la fin du bail (${leaseEnd.toLocaleDateString("fr-FR")})`,
        };
      }
    }

    // Supprimer les anciens paliers et recréer
    await prisma.leaseRentStep.deleteMany({ where: { leaseId } });

    const created = await prisma.leaseRentStep.createMany({
      data: steps.map((step, index) => ({
        leaseId,
        label: step.label,
        startDate: new Date(step.startDate),
        endDate: step.endDate ? new Date(step.endDate) : null,
        rentHT: step.rentHT,
        chargesHT: step.chargesHT ?? null,
        position: index,
      })),
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "LeaseRentStep",
      entityId: leaseId,
      details: { stepsCount: created.count },
    });

    revalidatePath(`/baux/${leaseId}`);
    return { success: true, data: { count: created.count } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createRentSteps]", error);
    return { success: false, error: "Erreur lors de la création des paliers" };
  }
}

export async function updateRentStep(
  societyId: string,
  input: { id: string; label: string; startDate: string; endDate?: string | null; rentHT: number; chargesHT?: number | null }
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

    const parsed = updateRentStepSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const { id, ...data } = parsed.data;

    const step = await prisma.leaseRentStep.findFirst({
      where: { id, lease: { societyId, deletedAt: null } },
      select: { id: true, leaseId: true },
    });
    if (!step) return { success: false, error: "Palier introuvable" };

    // Vérifier cohérence avec le bail et les autres paliers
    const lease = await prisma.lease.findFirst({
      where: { id: step.leaseId, societyId, deletedAt: null },
      select: { startDate: true, endDate: true },
    });
    if (lease) {
      const leaseStart = new Date(lease.startDate);
      const leaseEnd = lease.endDate ? new Date(lease.endDate) : null;
      const newStart = new Date(data.startDate);
      const newEnd = data.endDate ? new Date(data.endDate) : null;

      if (newEnd && newEnd <= newStart) {
        return { success: false, error: "La date de fin doit être postérieure à la date de début" };
      }
      if (newStart < leaseStart) {
        return { success: false, error: `La date de début ne peut pas être antérieure au début du bail (${leaseStart.toLocaleDateString("fr-FR")})` };
      }
      if (leaseEnd && newStart > leaseEnd) {
        return { success: false, error: `La date de début ne peut pas être postérieure à la fin du bail (${leaseEnd.toLocaleDateString("fr-FR")})` };
      }
      if (leaseEnd && newEnd && newEnd > leaseEnd) {
        return { success: false, error: `La date de fin ne peut pas dépasser la fin du bail (${leaseEnd.toLocaleDateString("fr-FR")})` };
      }

      // Vérifier les chevauchements avec les autres paliers
      const otherSteps = await prisma.leaseRentStep.findMany({
        where: { leaseId: step.leaseId, id: { not: id } },
        select: { label: true, startDate: true, endDate: true },
        orderBy: { startDate: "asc" },
      });
      for (const other of otherSteps) {
        const oStart = new Date(other.startDate);
        const oEnd = other.endDate ? new Date(other.endDate) : null;

        const overlap =
          (newEnd ? newEnd > oStart : true) && (oEnd ? oEnd > newStart : true);
        if (overlap) {
          return { success: false, error: `Chevauchement avec le palier "${other.label}"` };
        }
      }
    }

    await prisma.leaseRentStep.update({
      where: { id },
      data: {
        label: data.label,
        startDate: new Date(data.startDate),
        endDate: data.endDate ? new Date(data.endDate) : null,
        rentHT: data.rentHT,
        chargesHT: data.chargesHT ?? null,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "LeaseRentStep",
      entityId: id,
    });

    revalidatePath(`/baux/${step.leaseId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateRentStep]", error);
    return { success: false, error: "Erreur lors de la mise à jour du palier" };
  }
}

export async function deleteRentStep(
  societyId: string,
  stepId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "delete" });

    const step = await prisma.leaseRentStep.findFirst({
      where: { id: stepId, lease: { societyId, deletedAt: null } },
      select: { id: true, leaseId: true },
    });
    if (!step) return { success: false, error: "Palier introuvable" };

    await prisma.leaseRentStep.delete({ where: { id: stepId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "LeaseRentStep",
      entityId: stepId,
    });

    revalidatePath(`/baux/${step.leaseId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteRentStep]", error);
    return { success: false, error: "Erreur lors de la suppression du palier" };
  }
}
