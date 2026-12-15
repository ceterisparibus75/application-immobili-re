// Transferts de bail à effet futur (audit Codex du 17/12/2026, A88).
//
// `transferLeaseTenant` enregistre l'historique des titulaires avec les bonnes
// dates mais ne remplace `Lease.tenantId` qu'à la date d'effet : avant cette
// date, le titulaire courant reste le cédant (portail, relances, fiche). La
// tâche quotidienne `lease-alerts` applique les transferts arrivés à échéance
// (`applyDueTenantTransfers`). La facturation et les régularisations ne lisent
// de toute façon que l'historique (`lease-state-at.ts`).

import { prisma } from "@/lib/prisma";
import { parisToday, toParisDay } from "@/lib/paris-date";

/** Le transfert prend-il effet aujourd'hui ou avant (jour Europe/Paris) ? */
export function isTransferDue(effectiveAt: Date, now: Date = new Date()): boolean {
  return toParisDay(effectiveAt).getTime() <= parisToday(now).getTime();
}

/**
 * Aligne `Lease.tenantId` sur le titulaire en vigueur aujourd'hui pour les
 * baux dont un transfert programmé est arrivé à sa date d'effet. Idempotent.
 */
export async function applyDueTenantTransfers(now: Date = new Date()): Promise<{ applied: number; leaseIds: string[] }> {
  const rows = await prisma.leaseTenantHistory.findMany({
    where: {
      endDate: null,
      startDate: { lte: now },
      lease: { deletedAt: null, status: { not: "RESILIE" } },
    },
    select: { leaseId: true, tenantId: true, startDate: true, lease: { select: { tenantId: true } } },
  });
  const leaseIds: string[] = [];
  for (const row of rows ?? []) {
    if (!isTransferDue(row.startDate, now)) continue;
    if (row.lease.tenantId === row.tenantId) continue;
    await prisma.lease.update({ where: { id: row.leaseId }, data: { tenantId: row.tenantId } });
    leaseIds.push(row.leaseId);
  }
  return { applied: leaseIds.length, leaseIds };
}
