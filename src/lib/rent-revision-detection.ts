// Détection automatique des révisions de loyer (cron) — pas de "use server" :
// ce module parcourt toutes les sociétés et ne doit pas être appelable comme
// action serveur (M9). Seule la route /api/cron/rent-revisions l'utilise.

import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { checkSubscriptionActive } from "@/lib/plan-limits";
import {
  computeProposalForLeaseRecord,
  proposalToRevisionData,
  revisionLeaseSelect,
  type IndexCache,
  type RevisionLeaseRecord,
} from "@/lib/rent-revision-loader";
import { formatIndexQuarter, type RevisionProposal } from "@/lib/rent-revision-proposal";
import { formatDateFr } from "@/lib/paris-date";

/** Taille des lots de baux traités par le cron (M10). */
export const REVISION_DETECTION_BATCH_SIZE = 200;

export interface DetectPendingRevisionsResult {
  /** Propositions PROPOSEE créées */
  created: number;
  /** Échéances sans variation enregistrées comme traitées (VALIDEE à 0 %, M4) */
  autoValidated: number;
  /** Baux contrôlés dont la révision est bloquée (motif dans lastRevisionCheckError) */
  blocked: number;
  /** Baux ignorés car l'abonnement de la société n'est pas actif */
  skippedInactiveSubscription: number;
  errors: string[];
}

/** Motifs non signalés comme erreur de contrôle (situation normale). */
const SILENT_BLOCK_CODES = new Set(["NOT_DUE", "PENDING_EXISTS"]);

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

type DetectionLease = RevisionLeaseRecord & {
  tenant: { entityType: string; companyName: string | null; firstName: string | null; lastName: string | null };
  society: { userSocieties: Array<{ userId: string }> };
};

function tenantLabel(tenant: DetectionLease["tenant"]): string {
  return tenant.entityType === "PERSONNE_MORALE"
    ? (tenant.companyName ?? "—")
    : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || "—";
}

async function recordCheck(leaseId: string, now: Date, error: string | null): Promise<void> {
  await prisma.lease.update({
    where: { id: leaseId },
    data: { lastRevisionCheckAt: now, lastRevisionCheckError: error },
  });
}

/**
 * Révision à 0 % (M4) : l'échéance est enregistrée comme traitée par une
 * révision VALIDEE sans changement de loyer, pour que le calendrier avance.
 * L'indice de base du bail suit la référence (trimestre et valeur identiques).
 */
async function recordNoChangeRevision(lease: DetectionLease, proposal: RevisionProposal, now: Date): Promise<string> {
  const data = proposalToRevisionData(proposal);
  const revision = await prisma.$transaction(async (tx) => {
    const created = await tx.rentRevision.create({
      data: {
        leaseId: lease.id,
        ...data,
        newRentHT: lease.currentRentHT,
        formula: data.formula ?? `Aucune variation à l'échéance du ${proposal.scheduledDate ? formatDateFr(proposal.scheduledDate) : "—"}`,
        status: "VALIDEE",
        isValidated: true,
        validatedAt: now,
        source: "CRON",
      },
    });
    if (proposal.reference && !proposal.isFixedRate) {
      await tx.lease.update({
        where: { id: lease.id },
        data: {
          baseIndexValue: proposal.reference.value,
          baseIndexQuarter: formatIndexQuarter(proposal.reference.quarter, proposal.reference.year),
        },
      });
    }
    return created;
  });
  await createAuditLog({
    societyId: lease.societyId,
    action: "CREATE",
    entity: "RentRevision",
    entityId: revision.id,
    details: {
      source: "CRON",
      event: "AUTO_VALIDATE_NO_CHANGE",
      leaseId: lease.id,
      scheduledDate: proposal.scheduledDate?.toISOString() ?? null,
      rentHT: lease.currentRentHT,
      reason: proposal.blockReason?.message ?? null,
    },
  });
  return revision.id;
}

async function createProposedRevision(lease: DetectionLease, proposal: RevisionProposal): Promise<string | null> {
  const data = proposalToRevisionData(proposal);
  let revisionId: string;
  try {
    const revision = await prisma.rentRevision.create({
      data: { leaseId: lease.id, ...data, status: "PROPOSEE", isValidated: false, source: "CRON" },
    });
    revisionId = revision.id;
  } catch (error) {
    // Index unique partiel : une proposition a été créée en parallèle.
    if (isUniqueViolation(error)) return null;
    throw error;
  }

  await createAuditLog({
    societyId: lease.societyId,
    action: "CREATE",
    entity: "RentRevision",
    entityId: revisionId,
    details: {
      source: "CRON",
      leaseId: lease.id,
      scheduledDate: data.scheduledDate?.toISOString() ?? null,
      effectiveDate: data.effectiveDate.toISOString(),
      previousRentHT: data.previousRentHT,
      newRentHT: data.newRentHT,
      indexType: data.indexType,
      formula: data.formula,
      alerts: proposal.alerts.map((a) => a.code),
    },
  });

  const buildingName = lease.lot?.building?.name ?? "—";
  const lotNumber = lease.lot?.number ?? "—";
  for (const userSociety of lease.society.userSocieties) {
    await prisma.notification.create({
      data: {
        userId: userSociety.userId,
        societyId: lease.societyId,
        type: "RENT_REVISION",
        title: "Révision de loyer à valider",
        message: `${buildingName} — Lot ${lotNumber} (${tenantLabel(lease.tenant)}) : révision prévue le ${formatDateFr(data.effectiveDate)}. Nouveau loyer proposé : ${data.newRentHT.toFixed(2)} € HT.`,
        link: "/baux/revisions",
      },
    });
  }
  return revisionId;
}

/**
 * Parcourt les baux indexés en cours (par lots), calcule la révision via le
 * service unique et crée les propositions dues. Chaque bail reçoit un
 * `lastRevisionCheckAt` et, le cas échéant, le motif de blocage (I16).
 */
export async function detectPendingRevisions(options: { now?: Date } = {}): Promise<DetectPendingRevisionsResult> {
  const results: DetectPendingRevisionsResult = {
    created: 0,
    autoValidated: 0,
    blocked: 0,
    skippedInactiveSubscription: 0,
    errors: [],
  };
  const now = options.now ?? new Date();
  const indexCache: IndexCache = new Map();
  const subscriptionCache = new Map<string, boolean>();

  try {
    let cursor: string | undefined;
    for (;;) {
      const leases = ((await prisma.lease.findMany({
        where: { status: "EN_COURS", deletedAt: null, indexType: { not: null } },
        select: {
          ...revisionLeaseSelect,
          tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
          society: {
            select: {
              userSocieties: {
                where: { role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] } },
                select: { userId: true },
              },
            },
          },
        },
        orderBy: { id: "asc" },
        take: REVISION_DETECTION_BATCH_SIZE,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      })) ?? []) as DetectionLease[];
      if (leases.length === 0) break;

      for (const lease of leases) {
        try {
          let active = subscriptionCache.get(lease.societyId);
          if (active === undefined) {
            active = (await checkSubscriptionActive(lease.societyId)).active;
            subscriptionCache.set(lease.societyId, active);
          }
          if (!active) {
            results.skippedInactiveSubscription++;
            continue;
          }

          const proposal = await computeProposalForLeaseRecord(prisma, lease, { now, indexCache });
          const reason = proposal.blockReason;

          if (!reason && proposal.isDue) {
            const id = await createProposedRevision(lease, proposal);
            if (id) results.created++;
            await recordCheck(lease.id, now, null);
            continue;
          }
          if (reason?.code === "NO_CHANGE" && proposal.isDue) {
            await recordNoChangeRevision(lease, proposal, now);
            results.autoValidated++;
            await recordCheck(lease.id, now, null);
            continue;
          }
          if (reason && !SILENT_BLOCK_CODES.has(reason.code)) {
            results.blocked++;
            await recordCheck(lease.id, now, `${reason.code}: ${reason.message}`);
            continue;
          }
          await recordCheck(lease.id, now, null);
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Erreur inconnue";
          results.errors.push(`Bail ${lease.id} : ${msg}`);
          try {
            await recordCheck(lease.id, now, `ERROR: ${msg}`);
          } catch {
            // Contrôle non enregistré : l'erreur est déjà remontée.
          }
        }
      }

      if (leases.length < REVISION_DETECTION_BATCH_SIZE) break;
      cursor = leases[leases.length - 1].id;
    }
  } catch (error) {
    console.error("[detectPendingRevisions]", error);
    results.errors.push(error instanceof Error ? error.message : "Erreur globale");
  }

  return results;
}
