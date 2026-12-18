import type { Prisma } from "@/generated/prisma/client";

type StatsClient = Pick<Prisma.TransactionClient, "dataroomAccess">;

/**
 * Statistiques de consultation d'une dataroom (A268, audit du 16/12/2026), calculées par
 * agrégats sur TOUTE la période — jamais sur la liste des derniers accès affichés.
 *
 * Visiteur identifié = courriel saisi (sans casse) sinon adresse IP ; un accès sans l'un ni
 * l'autre ne compte pas comme visiteur.
 */
export function countDistinctVisitors(rows: Array<{ viewerEmail: string | null; ipAddress: string | null }>): number {
  const keys = new Set<string>();
  for (const row of rows) {
    const email = row.viewerEmail?.trim().toLowerCase();
    const key = email ? `e:${email}` : row.ipAddress?.trim() ? `i:${row.ipAddress.trim()}` : null;
    if (key) keys.add(key);
  }
  return keys.size;
}

export type DataroomAccessStats = {
  totalAccesses: number;
  uniqueVisitors: number;
  accessesSince: number;
  visitorsSince: number;
};

export async function getDataroomAccessStats(
  db: StatsClient,
  dataroomId: string,
  since: Date,
  /** Borne exclue de la période (rapport mensuel : 1er du mois en cours, A448). */
  until?: Date,
): Promise<DataroomAccessStats> {
  const sinceWhere = { dataroomId, createdAt: { gte: since, ...(until ? { lt: until } : {}) } };
  const [totalAccesses, accessesSince, visitors, visitorsSince] = await Promise.all([
    db.dataroomAccess.count({ where: { dataroomId } }),
    db.dataroomAccess.count({ where: sinceWhere }),
    db.dataroomAccess.groupBy({ by: ["viewerEmail", "ipAddress"], where: { dataroomId } }),
    db.dataroomAccess.groupBy({ by: ["viewerEmail", "ipAddress"], where: sinceWhere }),
  ]);
  return {
    totalAccesses,
    accessesSince,
    uniqueVisitors: countDistinctVisitors(visitors),
    visitorsSince: countDistinctVisitors(visitorsSince),
  };
}
