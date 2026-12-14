import { prisma } from "@/lib/prisma";

export type DocumentEntityIds = {
  buildingId?: string | null;
  lotId?: string | null;
  leaseId?: string | null;
  tenantId?: string | null;
};

/**
 * Vérifie que chaque entité à laquelle un document est rattaché appartient à
 * la société active. Renvoie le libellé de la première entité refusée, ou null
 * si tout est conforme (les identifiants absents sont ignorés).
 */
export async function findForeignDocumentEntity(
  societyId: string,
  ids: DocumentEntityIds
): Promise<"immeuble" | "lot" | "bail" | "locataire" | null> {
  const [building, lot, lease, tenant] = await Promise.all([
    ids.buildingId
      ? prisma.building.findFirst({ where: { id: ids.buildingId, societyId }, select: { id: true } })
      : Promise.resolve(true),
    ids.lotId
      ? prisma.lot.findFirst({ where: { id: ids.lotId, building: { societyId } }, select: { id: true } })
      : Promise.resolve(true),
    ids.leaseId
      ? prisma.lease.findFirst({ where: { id: ids.leaseId, societyId }, select: { id: true } })
      : Promise.resolve(true),
    ids.tenantId
      ? prisma.tenant.findFirst({ where: { id: ids.tenantId, societyId }, select: { id: true } })
      : Promise.resolve(true),
  ]);
  if (!building) return "immeuble";
  if (!lot) return "lot";
  if (!lease) return "bail";
  if (!tenant) return "locataire";
  return null;
}
