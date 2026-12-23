"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import type { ActionResult } from "@/actions/society";
import type { IndexType, RevisionStatus } from "@/generated/prisma/client";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { getRevisionStatus, type LeaseIndexationOverview } from "@/actions/rent-revision-shared";
import type { RevisionProposal } from "@/lib/rent-revision-proposal";
import { loadLeaseRevisionProposal, type RevisionLeaseRecord } from "@/lib/rent-revision-loader";

export async function getPendingRevisions(
  societyId: string
): Promise<
  ActionResult<
    Array<{
      id: string;
      effectiveDate: Date;
      scheduledDate: Date | null;
      previousRentHT: number;
      newRentHT: number;
      indexType: IndexType;
      baseIndexValue: number;
      newIndexValue: number;
      formula: string | null;
      isValidated: boolean;
      status: RevisionStatus;
      source: string | null;
      notifiedAt: Date | null;
      createdAt: Date;
      lease: {
        id: string;
        startDate: Date;
        currentRentHT: number;
        tenant: {
          id: string;
          entityType: string;
          companyName: string | null;
          firstName: string | null;
          lastName: string | null;
        };
        lot: {
          number: string;
          building: { id: string; name: string; city: string };
        };
      };
    }>
  >
> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "read" });

    const revisions = await prisma.rentRevision.findMany({
      where: {
        status: "PROPOSEE",
        lease: { societyId, status: "EN_COURS" },
      },
      include: {
        lease: {
          select: {
            id: true,
            startDate: true,
            currentRentHT: true,
            tenant: {
              select: {
                id: true,
                entityType: true,
                companyName: true,
                firstName: true,
                lastName: true,
              },
            },
            lot: {
              select: {
                number: true,
                building: { select: { id: true, name: true, city: true } },
              },
            },
          },
        },
      },
      orderBy: { effectiveDate: "asc" },
    });

    return { success: true, data: revisions };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[getPendingRevisions]", error);
    return {
      success: false,
      error: "Erreur lors de la récupération des révisions",
    };
  }
}

const REGIME_NOTES: Record<string, string> = {
  LOI_1989:
    "Bail d'habitation (loi 1989, art. 17-1) : variation annuelle de l'IRL, pas d'effet antérieur à la demande, révision non réclamée dans l'année perdue.",
  ECHELLE_MOBILE:
    "Clause d'échelle mobile : indexation à chaque échéance ; au-delà de +25 % depuis la dernière fixation, révision judiciaire possible (L145-39).",
  REVISION_TRIENNALE:
    "Révision triennale (L145-37/38) : sur demande d'une partie, tous les 3 ans au moins, effet à la date de la demande.",
  CONTRACTUEL: "Indexation contractuelle : appliquée selon la clause du bail.",
};

/** Construit l'aperçu de la fiche bail à partir de la proposition du service unique. */
function buildLeaseIndexationOverview(
  lease: RevisionLeaseRecord,
  proposal: RevisionProposal,
  now: Date = new Date(),
): LeaseIndexationOverview {
  const lastValidated = lease.rentRevisions.find((r) => r.status === "VALIDEE") ?? null;
  const pending = proposal.pendingRevision;
  const blockCode = proposal.blockReason?.code ?? null;
  const dateForStatus = proposal.isDue ? proposal.scheduledDate : proposal.nextScheduledDate;
  const timeStatus = dateForStatus ? getRevisionStatus(dateForStatus, now) : null;

  let statusLabel: string;
  let statusVariant: LeaseIndexationOverview["statusVariant"];
  if (!lease.indexType) {
    statusLabel = "Sans indexation";
    statusVariant = "outline";
  } else if (blockCode === "PENDING_EXISTS") {
    statusLabel = "Révision en attente";
    statusVariant = "warning";
  } else if (blockCode === "RENT_CHANGED") {
    statusLabel = "Proposition à recalculer";
    statusVariant = "destructive";
  } else if (blockCode === "INDEX_NOT_PUBLISHED") {
    statusLabel = "En attente parution INSEE";
    statusVariant = "secondary";
  } else if (blockCode === "DPE_FREEZE") {
    statusLabel = "Loyer gelé (DPE F/G)";
    statusVariant = "secondary";
  } else if (blockCode === "NO_CHANGE") {
    statusLabel = "Aucune variation";
    statusVariant = "secondary";
  } else if (
    blockCode === "BASE_QUARTER_MISSING" ||
    blockCode === "BASE_INDEX_MISSING" ||
    blockCode === "FIXED_RATE_MISSING" ||
    blockCode === "INDEX_HISTORY_MISSING" ||
    blockCode === "VARIATION_TOO_HIGH"
  ) {
    statusLabel = "À compléter";
    statusVariant = "destructive";
  } else if (blockCode === "LEASE_INACTIVE") {
    statusLabel = "Bail inactif";
    statusVariant = "outline";
  } else {
    statusLabel = timeStatus?.label ?? "À vérifier";
    statusVariant = timeStatus?.variant ?? "secondary";
  }

  const canGenerateRevision =
    lease.status === "EN_COURS" &&
    proposal.isDue &&
    (proposal.blockReason === null || blockCode === "NO_CHANGE");

  return {
    isIndexed: Boolean(lease.indexType),
    indexType: lease.indexType,
    regime: lease.indexType ? proposal.regime : null,
    regimeIsExplicit: Boolean(lease.indexationRegime),
    currentRentHT: lease.currentRentHT,
    baseIndexValue: lease.baseIndexValue,
    baseIndexQuarter: lease.baseIndexQuarter,
    initialIndexValue: lease.initialIndexValue,
    initialIndexQuarter: lease.initialIndexQuarter,
    revisionFrequency: proposal.frequencyMonths,
    nextRevisionDate: lease.indexType ? (proposal.effectiveDate?.toISOString() ?? null) : null,
    scheduledDate: lease.indexType ? (proposal.scheduledDate?.toISOString() ?? null) : null,
    statusLabel,
    statusVariant,
    missedRevisions: proposal.coveredScheduleCount,
    pendingRevision: pending
      ? {
          id: pending.id,
          effectiveDate: pending.effectiveDate.toISOString(),
          scheduledDate: pending.scheduledDate?.toISOString() ?? null,
          newRentHT: pending.newRentHT,
          formula: pending.formula ?? null,
          isStale: Math.abs(pending.previousRentHT - lease.currentRentHT) > 0.005,
        }
      : null,
    lastValidatedRevisionDate: lastValidated?.effectiveDate.toISOString() ?? null,
    referenceIndexValue: proposal.isFixedRate ? null : (proposal.reference?.value ?? null),
    referenceIndexQuarter: proposal.reference ? `T${proposal.reference.quarter}` : null,
    referenceIndexYear: proposal.reference?.year ?? null,
    estimatedNewRentHT: proposal.newRentHT,
    formula: proposal.formula,
    canGenerateRevision,
    blockReason: proposal.blockReason?.message ?? null,
    blockCode,
    alerts: proposal.alerts,
    legalNote: lease.indexType ? (REGIME_NOTES[proposal.regime] ?? null) : null,
    lastRevisionCheckAt: lease.lastRevisionCheckAt?.toISOString() ?? null,
    lastRevisionCheckError: lease.lastRevisionCheckError,
  };
}

export async function getLeaseIndexationOverview(
  societyId: string,
  leaseId: string
): Promise<ActionResult<LeaseIndexationOverview>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "baux", permission: "read" });

    const now = new Date();
    const loaded = await loadLeaseRevisionProposal(prisma, societyId, leaseId, { now });
    if (!loaded) return { success: false, error: "Bail introuvable" };

    return { success: true, data: buildLeaseIndexationOverview(loaded.lease, loaded.proposal, now) };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getLeaseIndexationOverview]", error);
    return { success: false, error: "Erreur lors de la récupération de l'indexation" };
  }
}

