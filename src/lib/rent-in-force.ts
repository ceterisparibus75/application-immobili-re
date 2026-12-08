// Loyer « en vigueur » d'un bail hors facturation (KPI, listes, rapports).
//
// `Lease.currentRentHT` est mis à jour dès la VALIDATION d'une révision, même
// si sa date d'effet est future : l'afficher tel quel ferait apparaître la
// hausse avant son effet. Le loyer en vigueur à une date est obtenu en
// remontant la chaîne des révisions validées (resolveRentFromRevisions, même
// règle que la facturation). Les franchises et paliers restent du ressort de
// la facturation (computeRentForPeriod) et ne sont pas appliqués ici.

import { prisma } from "@/lib/prisma";
import { resolveRentFromRevisions, validatedRevisionsSelect, type ValidatedRevisionLike } from "@/lib/rent-period";

/** Sélection Prisma à ajouter au `select` d'un bail : `rentRevisions: rentRevisionsInForceSelect`. */
export const rentRevisionsInForceSelect = validatedRevisionsSelect;

export interface LeaseRentInForceInput {
  currentRentHT: number;
  /** Révisions validées (rentRevisionsInForceSelect) ; absentes → currentRentHT */
  rentRevisions?: ValidatedRevisionLike[] | null;
}

/** Loyer HT par échéance en vigueur à `date` (aujourd'hui par défaut). */
export function rentInForce(lease: LeaseRentInForceInput, date: Date = new Date()): number {
  return resolveRentFromRevisions(lease.currentRentHT, lease.rentRevisions, date);
}

/**
 * Révisions validées dont l'effet est postérieur à `date`, par bail, pour les
 * listes qui chargent déjà les baux sans leurs révisions : seules ces
 * révisions changent le résultat de rentInForce (la chaîne s'arrête à la
 * première révision déjà en vigueur). À n'appeler qu'après contrôle d'accès
 * à la société.
 */
export async function loadFutureValidatedRevisions(
  societyId: string,
  date: Date = new Date(),
  leaseIds?: string[],
): Promise<Map<string, ValidatedRevisionLike[]>> {
  const rows = await prisma.rentRevision.findMany({
    where: {
      isValidated: true,
      effectiveDate: { gt: date },
      lease: { societyId },
      ...(leaseIds ? { leaseId: { in: leaseIds } } : {}),
    },
    orderBy: { effectiveDate: "asc" },
    select: { leaseId: true, effectiveDate: true, previousRentHT: true, newRentHT: true },
  });
  const byLease = new Map<string, ValidatedRevisionLike[]>();
  for (const { leaseId, ...revision } of rows) {
    const list = byLease.get(leaseId) ?? [];
    list.push(revision);
    byLease.set(leaseId, list);
  }
  return byLease;
}
