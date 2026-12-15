// Disponibilité d'un lot à rattacher à un bail (audit Codex, A91).
//
// Deux gestionnaires ne doivent pas pouvoir rattacher le même lot à deux baux
// actifs : dans une transaction, verrou de ligne sur chaque lot
// (`lockLotsForUpdate`), contrôle (`lotsOccupiedByOtherLeases`), puis
// rattachement. Utilisé par l'ajout de lot par avenant et par la création de bail.

import type { Prisma } from "@/generated/prisma/client";
import { leaseOccupancyEnd } from "@/lib/rent-period";
import { toParisDay } from "@/lib/paris-date";

const LEASE_ACTIVE_STATUSES = ["EN_COURS"] as const;

/**
 * Lots déjà occupés par un AUTRE bail actif à la date d'effet (A91). À appeler
 * dans une transaction après avoir verrouillé les lignes des lots
 * (`lockLotsForUpdate`) : deux enregistrements concurrents se sérialisent.
 */
export async function lotsOccupiedByOtherLeases(
  tx: Prisma.TransactionClient,
  lotIds: string[],
  options: { excludeLeaseId?: string; from: Date },
): Promise<string[]> {
  if (lotIds.length === 0) return [];
  const others = await tx.lease.findMany({
    where: {
      status: { in: [...LEASE_ACTIVE_STATUSES] },
      deletedAt: null,
      ...(options.excludeLeaseId ? { id: { not: options.excludeLeaseId } } : {}),
      OR: [{ lotId: { in: lotIds } }, { leaseLots: { some: { lotId: { in: lotIds } } } }],
    },
    select: {
      id: true,
      lotId: true,
      startDate: true,
      entryDate: true,
      endDate: true,
      exitDate: true,
      status: true,
      leaseLots: { select: { lotId: true } },
      lot: { select: { number: true } },
    },
  });
  const from = toParisDay(options.from).getTime();
  const occupied = new Set<string>();
  for (const other of others ?? []) {
    // Bail dont la sortie (programmée) précède la date d'effet : le lot sera libre.
    const end = leaseOccupancyEnd(other);
    if (end && end.getTime() < from) continue;
    for (const id of [other.lotId, ...(other.leaseLots ?? []).map((l) => l.lotId)]) {
      if (lotIds.includes(id)) occupied.add(id);
    }
  }
  return [...occupied];
}

/** Verrou de ligne sur les lots (`SELECT … FOR UPDATE`), dans une transaction. */
export async function lockLotsForUpdate(tx: Prisma.TransactionClient, lotIds: string[]): Promise<void> {
  const ids = [...new Set(lotIds)].sort();
  for (const id of ids) {
    await tx.$queryRaw`SELECT "id" FROM "Lot" WHERE "id" = ${id} FOR UPDATE`;
  }
}

