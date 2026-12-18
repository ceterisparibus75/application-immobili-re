// Chargement des données nécessaires à computeRevisionProposal — pas de "use server".

import { prisma } from "@/lib/prisma";
import type { IndexType, Prisma } from "@/generated/prisma/client";
import {
  computeRevisionProposal,
  resolveCapTerritory,
  resolveDpeClass,
  type RevisionProposal,
  type RevisionProposalContext,
} from "@/lib/rent-revision-proposal";

type PrismaLike = typeof prisma | Prisma.TransactionClient;

/** Champs du bail lus par le service de révision. */
export const revisionLeaseSelect = {
  id: true,
  societyId: true,
  leaseType: true,
  status: true,
  indexationRegime: true,
  indexType: true,
  baseIndexValue: true,
  baseIndexQuarter: true,
  initialIndexValue: true,
  initialIndexQuarter: true,
  currentRentHT: true,
  baseRentHT: true,
  startDate: true,
  entryDate: true,
  // Sortie du locataire (A543) : la simulation s'arrête à cette date.
  exitDate: true,
  // Gel DPE : date du contrat en cours (reconductions, renouvellements).
  endDate: true,
  durationMonths: true,
  // Colocation, sous-location : meublé ou vide (durée des reconductions, gel DPE).
  isFurnished: true,
  // Durée des reconductions d'un bail vide : 3 ou 6 ans selon le bailleur (art. 10).
  society: { select: { naturalPersonLessor: true } },
  revisionFrequency: true,
  revisionDateBasis: true,
  revisionCustomMonth: true,
  revisionCustomDay: true,
  fixedAnnualIndexationRate: true,
  fixedRateMode: true,
  tenantIsSme: true,
  comparisonIndexMode: true,
  indexationUpOnly: true,
  indexationFloorPct: true,
  indexationCapPct: true,
  lastRevisionCheckAt: true,
  lastRevisionCheckError: true,
  lot: {
    select: {
      number: true,
      dpeClass: true,
      building: {
        select: {
          name: true,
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
  // Renouvellements (gel DPE : un renouvellement est un nouveau contrat). Les
  // sélections qui redéfinissent `amendments` (tableau de bord, rappels) y
  // incluent aussi les avenants RENOUVELLEMENT.
  amendments: {
    where: { amendmentType: "RENOUVELLEMENT" },
    select: { amendmentType: true, effectiveDate: true },
  },
  rentRevisions: {
    orderBy: { effectiveDate: "desc" },
    select: {
      id: true,
      status: true,
      scheduledDate: true,
      effectiveDate: true,
      previousRentHT: true,
      newRentHT: true,
      newIndexValue: true,
      formula: true,
      notifiedAt: true,
      createdAt: true,
    },
  },
} satisfies Prisma.LeaseSelect;

export type RevisionLeaseRecord = Prisma.LeaseGetPayload<{ select: typeof revisionLeaseSelect }>;

export type IndexCache = Map<IndexType, Array<{ quarter: number; year: number; value: number; releasedAt: Date | null }>>;

/** Indices d'un type, mis en cache (le cron les lit une seule fois). */
export async function getIndicesForType(
  db: PrismaLike,
  indexType: IndexType,
  cache?: IndexCache,
): Promise<Array<{ quarter: number; year: number; value: number; releasedAt: Date | null }>> {
  const cached = cache?.get(indexType);
  if (cached) return cached;
  const rows =
    (await db.inseeIndex.findMany({
      where: { indexType },
      select: { quarter: true, year: true, value: true, releasedAt: true },
      orderBy: [{ year: "asc" }, { quarter: "asc" }],
    })) ?? [];
  cache?.set(indexType, rows);
  return rows;
}

/** Construit le contexte de calcul à partir d'un bail chargé avec revisionLeaseSelect. */
export async function buildRevisionProposalContext(
  db: PrismaLike,
  lease: RevisionLeaseRecord,
  opts: { now?: Date; horizonDays?: number; indexCache?: IndexCache } = {},
): Promise<RevisionProposalContext> {
  const indices =
    lease.indexType && lease.indexType !== "POURCENTAGE_FIXE"
      ? await getIndicesForType(db, lease.indexType, opts.indexCache)
      : [];
  const dpe = resolveDpeClass(lease.lot?.dpeClass, lease.lot?.building?.diagnostics ?? []);
  return {
    now: opts.now,
    horizonDays: opts.horizonDays,
    indices,
    revisions: (lease.rentRevisions ?? []).map((r) => ({
      id: r.id,
      status: r.status,
      scheduledDate: r.scheduledDate,
      effectiveDate: r.effectiveDate,
      previousRentHT: r.previousRentHT,
      newRentHT: r.newRentHT,
      formula: r.formula,
    })),
    dpeClass: dpe.dpeClass,
    dpeSource: dpe.source,
    territory: resolveCapTerritory(lease.lot?.building?.postalCode),
    postalCode: lease.lot?.building?.postalCode ?? null,
    renewalDates: renewalDatesOf(lease.amendments),
    naturalPersonLessor: lease.society?.naturalPersonLessor ?? null,
    lastFixationRentHT: lease.baseRentHT,
  };
}

/** Dates d'effet des avenants de renouvellement (gel DPE). */
export function renewalDatesOf(amendments: Array<{ amendmentType?: string | null; effectiveDate: Date }> | null | undefined): Date[] {
  return (amendments ?? []).filter((a) => a.amendmentType === "RENOUVELLEMENT").map((a) => a.effectiveDate);
}

export async function computeProposalForLeaseRecord(
  db: PrismaLike,
  lease: RevisionLeaseRecord,
  opts: { now?: Date; horizonDays?: number; indexCache?: IndexCache } = {},
): Promise<RevisionProposal> {
  const ctx = await buildRevisionProposalContext(db, lease, opts);
  return computeRevisionProposal(lease, ctx);
}

/** Charge un bail de la société et calcule sa proposition de révision. */
export async function loadLeaseRevisionProposal(
  db: PrismaLike,
  societyId: string,
  leaseId: string,
  opts: { now?: Date; horizonDays?: number } = {},
): Promise<{ lease: RevisionLeaseRecord; proposal: RevisionProposal } | null> {
  const lease = await db.lease.findFirst({
    where: { id: leaseId, societyId, deletedAt: null },
    select: revisionLeaseSelect,
  });
  if (!lease) return null;
  const proposal = await computeProposalForLeaseRecord(db, lease, opts);
  return { lease, proposal };
}

/** Données à enregistrer sur une RentRevision créée à partir d'une proposition. */
export function proposalToRevisionData(proposal: RevisionProposal) {
  const isFixed = proposal.isFixedRate;
  return {
    scheduledDate: proposal.scheduledDate,
    effectiveDate: proposal.effectiveDate as Date,
    previousRentHT: proposal.previousRentHT,
    newRentHT: proposal.newRentHT ?? proposal.previousRentHT,
    indexType: proposal.indexType as IndexType,
    // Taux fixe : indices conventionnels 100 → 100×facteur, jamais recopiés sur le bail (C3).
    baseIndexValue: isFixed ? 100 : (proposal.base?.value ?? 0),
    newIndexValue: isFixed
      ? Math.round((100 * (proposal.newRentHT ?? proposal.previousRentHT)) / (proposal.previousRentHT || 1) * 10000) / 10000
      : (proposal.reference?.value ?? proposal.base?.value ?? 0),
    referenceQuarter: proposal.reference?.quarter ?? null,
    referenceYear: proposal.reference?.year ?? null,
    baseQuarter: proposal.base?.quarter ?? null,
    baseYear: proposal.base?.year ?? null,
    formula: proposal.formula,
  };
}
