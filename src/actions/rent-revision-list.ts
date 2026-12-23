"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import type { ActionResult } from "@/actions/society";
import type { IndexType, RevisionStatus } from "@/generated/prisma/client";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import {
  computeProposalForLeaseRecord,
  revisionLeaseSelect,
  type IndexCache,
} from "@/lib/rent-revision-loader";
import { isEffectWithoutDemand, resolveIndexationRegime } from "@/lib/rent-revision-proposal";
import { isProofToVerify } from "@/lib/email-delivery-proof-to-verify";
import { getLeaseListIndexationStatus, type LeaseIndexationListStatus } from "@/lib/revision-list-status";
import {
  REVISION_SEND_RESERVATION_SUBJECT,
  REVISION_UNCERTAIN_RETRY_WINDOW_MS,
  lastAcceptedRevisionSendAt,
  RECORD_CANDIDATE_STATUSES,
  computeRevisionRecordGap,
  hasRevisionRecordGap,
  type RevisionProofForRecord,
} from "@/lib/revision-notification-record";
import { revisionLettersToFile } from "@/lib/revision-letter-server";
import { revisionListFilterSchema, type RevisionListFilter } from "@/validations/rent-simulation";

function handleError(error: unknown, label: string, fallback: string): { success: false; error: string } {
  if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
  if (error instanceof ForbiddenError) return { success: false, error: error.message };
  console.error(`[${label}]`, error);
  return { success: false, error: fallback };
}

/**
 * Statut d'indexation de chaque bail en cours de la société, calculé par le
 * service unique (computeRevisionProposal) — utilisé par la liste /baux.
 */
export async function getLeasesIndexationStatus(
  societyId: string,
): Promise<ActionResult<Record<string, LeaseIndexationListStatus>>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "baux", permission: "read" });
    const leases = await prisma.lease.findMany({
      where: { societyId, deletedAt: null, status: "EN_COURS", indexType: { not: null } },
      select: revisionLeaseSelect,
    });
    const now = new Date();
    const indexCache: IndexCache = new Map();
    const statuses: Record<string, LeaseIndexationListStatus> = {};
    for (const lease of leases) {
      const proposal = await computeProposalForLeaseRecord(prisma, lease, { now, indexCache });
      statuses[lease.id] = getLeaseListIndexationStatus(proposal);
    }
    return { success: true, data: statuses };
  } catch (error) {
    return handleError(error, "getLeasesIndexationStatus", "Erreur lors du calcul des statuts d'indexation");
  }
}

export type SocietyRevisionItem = {
  id: string;
  status: RevisionStatus;
  scheduledDate: Date | null;
  effectiveDate: Date;
  previousRentHT: number;
  newRentHT: number;
  indexType: IndexType;
  baseIndexValue: number;
  newIndexValue: number;
  formula: string | null;
  source: string | null;
  createdAt: Date;
  notifiedAt: Date | null;
  notificationFileUrl: string | null;
  /**
   * Un envoi accepté n'est pas reflété par la révision (date de demande ou courrier
   * envoyé) : bouton « Reprendre l'enregistrement » (A538, relecture R13), calculé ici
   * depuis les preuves d'envoi, sans colonne dédiée.
   */
  notificationRecordPending: boolean;
  /**
   * Courrier envoyé rattaché à la révision (`notificationFileUrl`) mais absent de la GED :
   * « Courrier à classer dans les documents », bouton « Classer le courrier » (décision
   * « Indicateur « à classer » » du 17/12/2026, relecture R19). Calculé à la lecture, sans colonne.
   */
  letterToFile: boolean;
  /**
   * Révision validée (habitation ou triennale) dont l'effet est passé sans demande
   * enregistrée : alerte sur la révision, réglée à la main (décision du 16/12/2026).
   */
  effectWithoutDemand: boolean;
  /**
   * Dernier envoi à l'issue incertaine (preuve « en cours d'envoi » sans identifiant du
   * prestataire) : `toVerify` passé 24 h sans confirmation (relecture R14), sinon en attente.
   */
  /**
   * Envoi à l'issue incertaine le plus récent. `retryUntil` : fin de la reprise sans doublon
   * (`REVISION_UNCERTAIN_RETRY_WINDOW_MS`, 23 h) ; passé ce délai (`retryWindowPassed`),
   * « Renvoyer » fait un nouvel envoi et l'envoi est présenté « à vérifier » (relecture R17).
   */
  notificationUncertain: { since: Date; toVerify: boolean; retryUntil: Date; retryWindowPassed: boolean } | null;
  /** Dernier envoi accepté par la messagerie : bouton « Renvoyer » (décision A du 17/12/2026). */
  lastAcceptedSendAt: Date | null;
  validatedAt: Date | null;
  validatedByName: string | null;
  rejectedAt: Date | null;
  rejectedByName: string | null;
  rejectionReason: string | null;
  regime: string;
  /** Proposition obsolète : le loyer du bail a changé depuis */
  isStale: boolean;
  lease: {
    id: string;
    status: string;
    currentRentHT: number;
    tenantName: string;
    lotNumber: string;
    buildingName: string;
    buildingCity: string;
  };
};

/**
 * Révisions de la société, tous statuts (filtrables), avec motif et auteur
 * des rejets / renonciations — page /baux/revisions.
 */
export async function getSocietyRevisions(
  societyId: string,
  filter: RevisionListFilter = {},
): Promise<ActionResult<SocietyRevisionItem[]>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "baux", permission: "read" });
    const parsed = revisionListFilterSchema.safeParse(filter);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    const { statuses, leaseId, ids, limit } = parsed.data;
    if (ids && ids.length === 0) return { success: true, data: [] };

    const revisions = await prisma.rentRevision.findMany({
      where: {
        lease: { societyId, deletedAt: null, ...(leaseId ? { id: leaseId } : {}) },
        ...(statuses && statuses.length > 0 ? { status: { in: statuses } } : {}),
        ...(ids ? { id: { in: ids } } : {}),
      },
      orderBy: [{ status: "asc" }, { effectiveDate: "desc" }],
      take: limit,
      select: {
        id: true,
        status: true,
        scheduledDate: true,
        effectiveDate: true,
        previousRentHT: true,
        newRentHT: true,
        indexType: true,
        baseIndexValue: true,
        newIndexValue: true,
        formula: true,
        source: true,
        createdAt: true,
        notifiedAt: true,
        notificationFileUrl: true,
        validatedAt: true,
        validatedBy: true,
        rejectedAt: true,
        rejectedById: true,
        rejectionReason: true,
        lease: {
          select: {
            id: true,
            status: true,
            currentRentHT: true,
            leaseType: true,
            indexationRegime: true,
            tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
            lot: { select: { number: true, building: { select: { name: true, city: true } } } },
          },
        },
      },
    });

    // Preuves d'envoi des révisions encore actives (index entityType + entityId).
    const activeIds = revisions.filter((r) => r.status === "PROPOSEE" || r.status === "VALIDEE").map((r) => r.id);
    const proofRows = activeIds.length
      ? await prisma.emailDeliveryProof.findMany({
          where: {
            societyId,
            entityType: "RentRevision",
            entityId: { in: activeIds },
            status: { in: [...RECORD_CANDIDATE_STATUSES] },
          },
          select: {
            id: true,
            entityId: true,
            sentAt: true,
            status: true,
            providerMessageId: true,
            attachmentStoragePath: true,
            evidence: true,
            subject: true,
          },
        })
      : [];
    const now = new Date();
    const lettersToFile = await revisionLettersToFile(societyId, revisions.map((r) => r.notificationFileUrl));
    const proofsByRevision = new Map<string, RevisionProofForRecord[]>();
    // Réservations jamais complétées (décision A du 17/12/2026) : aucun courriel n'est parti.
    for (const { entityId, subject, ...proof } of proofRows) {
      if (!entityId || subject === REVISION_SEND_RESERVATION_SUBJECT) continue;
      const list = proofsByRevision.get(entityId) ?? [];
      list.push(proof);
      proofsByRevision.set(entityId, list);
    }

    const uncertainOf = (proofs: RevisionProofForRecord[], at: Date) => {
      const pending = proofs
        .filter((p) => p.status === "SENDING" && !p.providerMessageId)
        .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime())[0];
      if (!pending) return null;
      const retryUntil = new Date(pending.sentAt.getTime() + REVISION_UNCERTAIN_RETRY_WINDOW_MS);
      const retryWindowPassed = at.getTime() >= retryUntil.getTime();
      return {
        since: pending.sentAt,
        toVerify: retryWindowPassed || isProofToVerify({ status: pending.status, createdAt: pending.sentAt }, at),
        retryUntil,
        retryWindowPassed,
      };
    };

    const userIds = [
      ...new Set(revisions.flatMap((r) => [r.validatedBy, r.rejectedById]).filter((id): id is string => Boolean(id))),
    ];
    const users = userIds.length
      ? await prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, firstName: true, lastName: true, email: true },
        })
      : [];
    const userName = new Map(
      users.map((u) => [u.id, u.name || [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email]),
    );

    return {
      success: true,
      data: revisions.map((r) => {
        const t = r.lease.tenant;
        return {
          id: r.id,
          status: r.status,
          scheduledDate: r.scheduledDate,
          effectiveDate: r.effectiveDate,
          previousRentHT: r.previousRentHT,
          newRentHT: r.newRentHT,
          indexType: r.indexType,
          baseIndexValue: r.baseIndexValue,
          newIndexValue: r.newIndexValue,
          formula: r.formula,
          source: r.source,
          createdAt: r.createdAt,
          notifiedAt: r.notifiedAt,
          notificationFileUrl: r.notificationFileUrl,
          letterToFile: Boolean(r.notificationFileUrl && lettersToFile.has(r.notificationFileUrl)),
          notificationRecordPending: proofsByRevision.has(r.id)
            ? hasRevisionRecordGap(
                computeRevisionRecordGap(
                  {
                    status: r.status,
                    regime: resolveIndexationRegime(r.lease),
                    effectiveDate: r.effectiveDate,
                    notifiedAt: r.notifiedAt,
                    notificationFileUrl: r.notificationFileUrl,
                  },
                  proofsByRevision.get(r.id) ?? [],
                ),
              )
            : false,
          effectWithoutDemand: isEffectWithoutDemand(
            { regime: resolveIndexationRegime(r.lease), status: r.status, effectiveDate: r.effectiveDate, notifiedAt: r.notifiedAt },
            now,
          ),
          notificationUncertain: uncertainOf(proofsByRevision.get(r.id) ?? [], now),
          lastAcceptedSendAt: lastAcceptedRevisionSendAt(proofsByRevision.get(r.id) ?? []),
          validatedAt: r.validatedAt,
          validatedByName: r.validatedBy ? (userName.get(r.validatedBy) ?? null) : null,
          rejectedAt: r.rejectedAt,
          rejectedByName: r.rejectedById ? (userName.get(r.rejectedById) ?? null) : null,
          rejectionReason: r.rejectionReason,
          regime: resolveIndexationRegime(r.lease),
          isStale: r.status === "PROPOSEE" && Math.abs(r.previousRentHT - r.lease.currentRentHT) > 0.005,
          lease: {
            id: r.lease.id,
            status: r.lease.status,
            currentRentHT: r.lease.currentRentHT,
            tenantName:
              t.entityType === "PERSONNE_MORALE"
                ? (t.companyName ?? "—")
                : [t.firstName, t.lastName].filter(Boolean).join(" ") || "—",
            lotNumber: r.lease.lot.number,
            buildingName: r.lease.lot.building.name,
            buildingCity: r.lease.lot.building.city,
          },
        };
      }),
    };
  } catch (error) {
    return handleError(error, "getSocietyRevisions", "Erreur lors de la récupération des révisions");
  }
}
