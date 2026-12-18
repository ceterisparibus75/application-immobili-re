// Périmètre des baux dans les rapports (audit Codex du 16/12/2026, A197 à A199).
//
// Règle unique d'occupation : `isLeaseOccupyingAt` (et son équivalent en
// requête `getOccupyingLeaseWhere`, qui ne fait que présélectionner : le
// résultat est toujours refiltré par `isLeaseOccupyingAt`). Un bail en
// contentieux sans sortie effective occupe le lot (A198).
//
// Lots d'un bail à une date : lot principal ET lots secondaires (`LeaseLot`),
// composition reconstituée à la date du rapport par les avenants de lot
// (`lotIdsAt` / `primaryLotIdAt`, `src/lib/lease-state-at.ts`, A197). Le loyer
// du bail reste rattaché à son lot principal à cette date : un lot secondaire
// est occupé mais ne porte aucun loyer (jamais compté deux fois).

import type { Prisma } from "@/generated/prisma/client";
import { lotAmendmentsSelect, lotIdsAt, primaryLotIdAt } from "@/lib/lease-state-at";
import { rentAmendmentsInForceSelect } from "@/lib/rent-in-force";

const OCCUPYING_OPEN_STATUSES = ["EN_COURS", "RENOUVELE", "CONTENTIEUX"] as const;
const REPORT_FINANCIAL_LEASE_STATUSES = ["EN_COURS", "RENOUVELE", "RESILIE", "CONTENTIEUX"] as const;

/**
 * Équivalent en requête de `isLeaseOccupyingAt` : baux susceptibles d'occuper
 * un lot à `asOf`. Toujours refiltrer le résultat par `isLeaseOccupyingAt`.
 */
export function getOccupyingLeaseWhere(asOf = new Date()): Prisma.LeaseWhereInput {
  return {
    deletedAt: null,
    startDate: { lte: asOf },
    AND: [
      { OR: [{ exitDate: null }, { exitDate: { gte: asOf } }] },
      {
        OR: [
          { status: { in: [...OCCUPYING_OPEN_STATUSES] } },
          { status: "RESILIE", exitDate: { gte: asOf } },
          { status: "RESILIE", exitDate: null, endDate: { gte: asOf } },
        ],
      },
    ],
  };
}

export function getLeaseOverlapWhere(from: Date, to: Date): Prisma.LeaseWhereInput {
  return {
    deletedAt: null,
    status: { in: [...REPORT_FINANCIAL_LEASE_STATUSES] },
    startDate: { lte: to },
    // Inclut les baux en tacite reconduction (en cours, renouvelés ou en contentieux
    // dont endDate est passée) en les ajoutant comme branches OR indépendantes avec
    // exitDate null/valide.
    OR: [
      { endDate: { gte: from }, exitDate: null },
      { endDate: { gte: from }, exitDate: { gte: from } },
      { status: { in: [...OCCUPYING_OPEN_STATUSES] }, exitDate: null },
      { status: { in: [...OCCUPYING_OPEN_STATUSES] }, exitDate: { gte: from } },
    ],
  };
}

export type LeaseOccupancyFields = {
  status: string;
  startDate: Date | string;
  endDate?: Date | string | null;
  exitDate?: Date | string | null;
  deletedAt?: Date | string | null;
};

/**
 * Le bail occupe-t-il le lot à la date de référence `asOf` ?
 * - jamais un bail supprimé ou pas encore commencé ;
 * - jamais après la sortie effective du locataire (`exitDate`) ;
 * - bail résilié : occupe jusqu'à sa sortie (`exitDate`, à défaut `endDate`) ;
 * - bail en cours, renouvelé ou en contentieux : occupe tant qu'il n'y a pas de
 *   sortie (tacite reconduction au-delà de `endDate`) ;
 * - bail en négociation : n'occupe pas.
 */
export function isLeaseOccupyingAt(lease: LeaseOccupancyFields, asOf: Date): boolean {
  if (lease.deletedAt) return false;
  const t = asOf.getTime();
  if (new Date(lease.startDate).getTime() > t) return false;
  if (lease.exitDate && new Date(lease.exitDate).getTime() < t) return false;
  if (lease.status === "RESILIE") {
    const end = lease.exitDate ?? lease.endDate;
    return end != null && new Date(end).getTime() >= t;
  }
  return (OCCUPYING_OPEN_STATUSES as readonly string[]).includes(lease.status);
}

// ─── Occupation des lots à une date ──────────────────────────────────────────

/**
 * Avenants d'un bail pour les rapports : une relation Prisma ne se charge
 * qu'une fois, la sélection réunit donc celle des avenants de loyer
 * (`rentAmendmentsInForceSelect`, lus par `rentHistory` qui écarte les avenants
 * sans loyer) et celle des avenants de lot (`lotAmendmentsSelect`).
 */
export const reportLeaseAmendmentsSelect = {
  orderBy: { effectiveDate: "asc" as const },
  select: {
    ...rentAmendmentsInForceSelect.select,
    ...lotAmendmentsSelect.select,
    amendmentType: true,
    createdAt: true,
  },
};

/** Champs d'un bail nécessaires au calcul d'occupation (`occupancyLeaseSelect`). */
export const occupancyLeaseSelect = {
  id: true,
  lotId: true,
  status: true,
  startDate: true,
  endDate: true,
  exitDate: true,
  deletedAt: true,
  leaseLots: { select: { lotId: true } },
  amendments: reportLeaseAmendmentsSelect,
} as const;

export type ReportAmendment = {
  effectiveDate: Date;
  previousRentHT?: number | null;
  newRentHT?: number | null;
  amendmentType?: string | null;
  otherChanges?: unknown;
  createdAt?: Date | null;
};

export type OccupancyLease = LeaseOccupancyFields & {
  id: string;
  lotId: string;
  leaseLots?: Array<{ lotId: string }> | null;
  amendments?: ReportAmendment[] | null;
};

export type LotOccupancy<L extends OccupancyLease> = {
  lease: L;
  /** Le lot porte-t-il le loyer du bail (lot principal à la date) ? */
  isPrimary: boolean;
  /** Lot principal du bail à la date (porte le loyer). */
  primaryLotId: string;
};

function lotAmendmentsOf(lease: OccupancyLease) {
  return (lease.amendments ?? [])
    .filter((a) => a.amendmentType == null || a.amendmentType === "AVENANT_LOT")
    .map((a) => ({ effectiveDate: new Date(a.effectiveDate), otherChanges: a.otherChanges, createdAt: a.createdAt ?? null }));
}

/** Lot principal et lots du bail à `asOf` (avenants de lot défaits après cette date). */
export function leaseLotsAt(lease: OccupancyLease, asOf: Date): { primaryLotId: string; lotIds: string[] } {
  const lotAmendments = lotAmendmentsOf(lease);
  const primaryLotId = primaryLotIdAt(lease.lotId, lotAmendments, asOf);
  const lotIds = new Set(lotIdsAt({ lotId: lease.lotId, leaseLots: lease.leaseLots, lotAmendments }, asOf));
  lotIds.add(primaryLotId);
  return { primaryLotId, lotIds: [...lotIds] };
}

/**
 * Occupation de chaque lot à `asOf` : bail qui l'occupe (`isLeaseOccupyingAt`)
 * et rôle du lot (principal = porte le loyer, secondaire = occupé sans loyer).
 * Si deux baux revendiquent un lot (données incohérentes), le lot principal
 * l'emporte, puis le bail le plus récent.
 */
export function lotOccupancyAt<L extends OccupancyLease>(leases: readonly L[], asOf: Date): Map<string, LotOccupancy<L>> {
  const out = new Map<string, LotOccupancy<L>>();
  for (const lease of leases) {
    if (!isLeaseOccupyingAt(lease, asOf)) continue;
    const { primaryLotId, lotIds } = leaseLotsAt(lease, asOf);
    for (const lotId of lotIds) {
      const candidate: LotOccupancy<L> = { lease, isPrimary: lotId === primaryLotId, primaryLotId };
      const current = out.get(lotId);
      if (
        !current ||
        (candidate.isPrimary && !current.isPrimary) ||
        (candidate.isPrimary === current.isPrimary &&
          new Date(lease.startDate).getTime() > new Date(current.lease.startDate).getTime())
      ) {
        out.set(lotId, candidate);
      }
    }
  }
  return out;
}

// ─── Lots occupés à une date (écrans de synthèse) ────────────────────────────

/**
 * Relations d'un lot à charger pour `lotOccupancyPredicate` (A349, audit du
 * 15/12/2026) : baux qui occupent le lot à `asOf` comme lot principal
 * (`leases`) ou secondaire (`leaseLots`), et nombre de baux non supprimés
 * rattachés (statut saisi d'un lot sans bail).
 */
export function lotOccupancyRelationsSelect(asOf: Date) {
  const where = getOccupyingLeaseWhere(asOf);
  return {
    leases: { where, select: occupancyLeaseSelect },
    leaseLots: { where: { lease: where }, select: { lease: { select: occupancyLeaseSelect } } },
    _count: { select: { leases: { where: { deletedAt: null } }, leaseLots: { where: { lease: { deletedAt: null } } } } },
  } satisfies Prisma.LotSelect;
}

export type LotOccupancyInput = {
  id: string;
  status?: string | null;
  leases?: readonly OccupancyLease[] | null;
  leaseLots?: readonly { lease: OccupancyLease }[] | null;
  _count?: { leases?: number; leaseLots?: number } | null;
};

/**
 * Lot occupé à `asOf` (règle unique des rapports, A349) : il porte, comme lot
 * principal ou secondaire, un bail qui l'occupe à cette date. Un bail qui n'a
 * pas commencé n'occupe rien, même si sa création a déjà passé le lot à
 * `OCCUPE` (statut stocké jamais modifié ici). Lot sans aucun bail rattaché :
 * le statut saisi fait foi (occupation déclarée).
 */
export function lotOccupancyPredicate(lots: readonly LotOccupancyInput[], asOf: Date): (lot: LotOccupancyInput) => boolean {
  const candidates = new Map<string, OccupancyLease>();
  for (const lot of lots) {
    for (const lease of lot.leases ?? []) candidates.set(lease.id, lease);
    for (const link of lot.leaseLots ?? []) candidates.set(link.lease.id, link.lease);
  }
  const occupancy = lotOccupancyAt([...candidates.values()], asOf);
  return (lot) => {
    if (occupancy.has(lot.id)) return true;
    const linked = (lot._count?.leases ?? 0) + (lot._count?.leaseLots ?? 0);
    return lot.status === "OCCUPE" && linked === 0;
  };
}
