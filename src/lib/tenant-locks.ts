import { Prisma } from "@/generated/prisma/client";

/**
 * Verrous de ligne des locataires (audit A587-A588, 17/12/2026).
 *
 * Toute opération qui suppose un locataire actif et peut croiser une fusion
 * (fusion elle-même, ajout d'un mandataire) se fait dans une
 * `prisma.$transaction` qui :
 *   1. verrouille les locataires concernés `FOR NO KEY UPDATE`, triés par
 *      identifiant (pas d'interblocage entre deux fusions en sens inverse) ;
 *   2. verrouille ensuite, pour une fusion, les baux de ces locataires, triés
 *      par identifiant — ordre unique : locataires, puis baux ;
 *   3. relit sous verrou que chaque locataire est encore actif (`deletedAt`
 *      nul) et refuse sinon.
 * `FOR NO KEY UPDATE` laisse passer les insertions qui référencent la ligne
 * (verrou `FOR KEY SHARE` des clés étrangères : création d'une facture, d'un
 * bail…) mais sérialise les opérations qui prennent ce même verrou. Jamais de
 * verrou sur la société.
 */

type RawClient = Pick<Prisma.TransactionClient, "$queryRaw">;

/** Verrouille les locataires (ordre stable par identifiant). */
export async function lockTenants(tx: RawClient, tenantIds: string[]): Promise<void> {
  const ids = [...new Set(tenantIds)].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "Tenant" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR NO KEY UPDATE`;
}

/** Verrouille les baux des locataires (à appeler après `lockTenants`). */
export async function lockLeasesOfTenants(tx: RawClient, tenantIds: string[]): Promise<void> {
  const ids = [...new Set(tenantIds)].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "Lease" WHERE "tenantId" IN (${Prisma.join(ids)}) ORDER BY "id" FOR NO KEY UPDATE`;
}

/**
 * Identifiants, parmi `tenantIds`, des locataires encore actifs de la société
 * (relecture à faire sous verrou).
 */
export async function activeTenantIds(
  tx: Pick<Prisma.TransactionClient, "tenant">,
  societyId: string,
  tenantIds: string[],
): Promise<Set<string>> {
  const rows = await tx.tenant.findMany({
    where: { id: { in: [...new Set(tenantIds)] }, societyId, deletedAt: null },
    select: { id: true },
  });
  return new Set((rows ?? []).map((r) => r.id));
}
