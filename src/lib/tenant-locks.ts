import { Prisma } from "@/generated/prisma/client";

/**
 * Verrous de ligne des locataires (audit A587-A588 et revue R17, 17/12/2026).
 *
 * Ordre unique : le locataire d'abord, toujours. Chemins couverts :
 *   - `mergeTenants` : les deux locataires `FOR NO KEY UPDATE` (triés par
 *     identifiant), puis leurs baux `FOR NO KEY UPDATE` (triés), puis relecture
 *     des deux fiches actives ; plus loin, leurs fiches d'annuaire
 *     `FOR NO KEY UPDATE` avant le transfert des notes et de l'adresse (D1) ;
 *   - `addTenantMandataire`, `deleteTenant`, `deactivateTenant` : le locataire
 *     `FOR NO KEY UPDATE`, puis relecture (fiche active, baux en cours) avant
 *     toute écriture (accès portail, fiche d'annuaire, locataire) ;
 *   - création d'un bail sur un locataire existant (`createLeaseInTransaction`) :
 *     après le verrou des lots, le locataire `FOR SHARE` puis relecture — elle
 *     attend une fusion en cours et refuse une fiche archivée ;
 *   - appels de loyer (`generateInvoiceFromLease`, `generateBatchInvoices`,
 *     tâche `generate-drafts`) : dans la transaction qui crée les appels, après
 *     le verrou consultatif du bail (`lockLeaseRentCalls`), le bail `FOR SHARE`
 *     et son titulaire relu (`shareLockLeaseHolder`) — un changement de
 *     titulaire pendant la génération (fusion) fait refuser l'appel ;
 *   - remplacement d'une fiche d'annuaire cochée à la synchronisation (D3) :
 *     le locataire puis sa fiche `FOR NO KEY UPDATE`, relecture et comparaison
 *     aux valeurs annoncées avant d'écrire.
 * `FOR NO KEY UPDATE` laisse passer les insertions qui référencent la ligne
 * (verrou `FOR KEY SHARE` des clés étrangères) ; `FOR SHARE` est compatible
 * avec lui-même (plusieurs créations simultanées) mais attend une fusion.
 * Jamais de verrou sur la société.
 *
 * Non couverts (risques résiduels connus, voir CLAUDE.md « Import en masse et
 * fusions ») : les autres créations qui référencent un locataire (facture
 * manuelle, avoir, régularisation, document, ticket…) et une part d'appel
 * destinée à un ancien titulaire fusionné pendant la génération.
 */

type RawClient = Pick<Prisma.TransactionClient, "$queryRaw">;

/** Délais des transactions courtes qui peuvent attendre une fusion (verrou de locataire). */
export const TENANT_LOCK_TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 };

/** Verrouille les locataires (ordre stable par identifiant). */
export async function lockTenants(tx: RawClient, tenantIds: string[]): Promise<void> {
  const ids = [...new Set(tenantIds)].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "Tenant" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR NO KEY UPDATE`;
}

/** Verrou partagé du locataire (création d'un bail) : attend une fusion en cours. */
export async function shareLockTenant(tx: RawClient, tenantId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${tenantId} FOR SHARE`;
}

/** Verrouille les baux des locataires (à appeler après `lockTenants`). */
export async function lockLeasesOfTenants(tx: RawClient, tenantIds: string[]): Promise<void> {
  const ids = [...new Set(tenantIds)].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "Lease" WHERE "tenantId" IN (${Prisma.join(ids)}) ORDER BY "id" FOR NO KEY UPDATE`;
}

/**
 * Verrouille les fiches d'annuaire des locataires (fusion, décision D1 ;
 * synchronisation fiche par fiche, D3). À appeler après `lockTenants` : ordre
 * locataire puis fiche, comme `updateTenant` et le portail (mise à jour du
 * locataire puis de sa fiche).
 */
export async function lockContactsOfTenants(tx: RawClient, tenantIds: string[]): Promise<void> {
  const ids = [...new Set(tenantIds)].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "Contact" WHERE "tenantId" IN (${Prisma.join(ids)}) ORDER BY "id" FOR NO KEY UPDATE`;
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

/** Le titulaire du bail a changé pendant la génération d'un appel de loyer. */
export class LeaseTenantChangedError extends Error {
  constructor() {
    super(
      "Le locataire de ce bail a changé pendant la génération (fusion de locataires ou changement de titulaire) : aucun appel n'a été créé pour ce bail. Relancez la génération.",
    );
    this.name = "LeaseTenantChangedError";
  }
}

/**
 * Verrou partagé du bail pour un appel de loyer (revue R17, M1), à prendre dans
 * la transaction qui crée l'appel, juste après `lockLeaseRentCalls`
 * (résolution de fusion rejouée par la relecture R19) : le bail est verrouillé
 * `FOR SHARE` à condition d'avoir encore le titulaire lu au début de la
 * génération (une fusion en cours, qui le tient `FOR NO KEY UPDATE`, est
 * attendue, puis la condition est relue) ; sinon la création est refusée. Les
 * tests (src/test/mocks/prisma.ts) renvoient par défaut « titulaire inchangé ».
 */
export async function shareLockLeaseHolder(
  tx: RawClient,
  leaseId: string,
  expectedTenantId: string,
): Promise<void> {
  // Une ligne verrouillée par la fusion est attendue, puis la condition est
  // réévaluée sur la version validée : titulaire changé = aucune ligne.
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Lease" WHERE "id" = ${leaseId} AND "tenantId" = ${expectedTenantId} FOR SHARE`;
  if (!Array.isArray(rows) || rows.length === 0) throw new LeaseTenantChangedError();
}
