import type { Prisma } from "@/generated/prisma/client";

const REPORT_ACTIVE_LEASE_STATUSES = ["EN_COURS", "RENOUVELE"] as const;
const REPORT_FINANCIAL_LEASE_STATUSES = ["EN_COURS", "RENOUVELE", "RESILIE", "CONTENTIEUX"] as const;

export function getActiveLeaseWhere(asOf = new Date()): Prisma.LeaseWhereInput {
  return {
    deletedAt: null,
    status: { in: [...REPORT_ACTIVE_LEASE_STATUSES] },
    startDate: { lte: asOf },
  };
}

export function getLeaseOverlapWhere(from: Date, to: Date): Prisma.LeaseWhereInput {
  return {
    deletedAt: null,
    status: { in: [...REPORT_FINANCIAL_LEASE_STATUSES] },
    startDate: { lte: to },
    // Inclut les baux en tacite reconduction (EN_COURS/RENOUVELE dont endDate est passée)
    // en les ajoutant comme branches OR indépendantes avec exitDate null/valide.
    OR: [
      { endDate: { gte: from }, exitDate: null },
      { endDate: { gte: from }, exitDate: { gte: from } },
      { status: { in: ["EN_COURS", "RENOUVELE"] }, exitDate: null },
      { status: { in: ["EN_COURS", "RENOUVELE"] }, exitDate: { gte: from } },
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
  return lease.status === "EN_COURS" || lease.status === "RENOUVELE" || lease.status === "CONTENTIEUX";
}
