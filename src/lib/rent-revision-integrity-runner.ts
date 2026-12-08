// Contrôle de cohérence des révisions exécuté par le cron rent-revisions (M6)
// — pas de "use server" : parcourt toutes les sociétés.
//
// Le résultat est mémorisé sur le bail dans `lastRevisionCheckError`, sur
// une ligne « INTEGRITY: … » distincte du motif de blocage écrit par la
// détection (aucune migration). Le digest quotidien compte ces baux.

import { prisma } from "@/lib/prisma";
import type { IndexType } from "@/generated/prisma/client";
import { getIndicesForType, type IndexCache } from "@/lib/rent-revision-loader";
import { checkLeaseRevisionIntegrity, mergeIntegrityIntoCheckError } from "@/lib/rent-revision-integrity";

export const INTEGRITY_BATCH_SIZE = 200;

export interface RevisionIntegrityRunResult {
  checked: number;
  /** Baux présentant au moins une anomalie */
  withIssues: number;
  /** Nombre total d'anomalies */
  issues: number;
  errors: string[];
}

export async function runRevisionIntegrityChecks(options: { now?: Date } = {}): Promise<RevisionIntegrityRunResult> {
  const result: RevisionIntegrityRunResult = { checked: 0, withIssues: 0, issues: 0, errors: [] };
  const now = options.now ?? new Date();
  const indexCache: IndexCache = new Map();

  try {
    let cursor: string | undefined;
    for (;;) {
      const leases =
        (await prisma.lease.findMany({
          where: { status: "EN_COURS", deletedAt: null, indexType: { not: null } },
          select: {
            id: true,
            currentRentHT: true,
            indexType: true,
            baseIndexValue: true,
            baseIndexQuarter: true,
            initialIndexValue: true,
            initialIndexQuarter: true,
            revisionFrequency: true,
            lastRevisionCheckError: true,
            rentRevisions: {
              where: { status: "VALIDEE" },
              orderBy: { effectiveDate: "asc" },
              select: {
                status: true,
                effectiveDate: true,
                scheduledDate: true,
                previousRentHT: true,
                newRentHT: true,
                newIndexValue: true,
                formula: true,
                referenceQuarter: true,
                referenceYear: true,
                validatedAt: true,
              },
            },
            amendments: {
              where: { newRentHT: { not: null } },
              select: {
                amendmentNumber: true,
                amendmentType: true,
                effectiveDate: true,
                previousRentHT: true,
                newRentHT: true,
                createdAt: true,
              },
            },
            rentSteps: { select: { startDate: true, rentHT: true } },
          },
          orderBy: { id: "asc" },
          take: INTEGRITY_BATCH_SIZE,
          ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        })) ?? [];
      if (leases.length === 0) break;

      for (const lease of leases) {
        try {
          const indices =
            lease.indexType && lease.indexType !== "POURCENTAGE_FIXE"
              ? await getIndicesForType(prisma, lease.indexType as IndexType, indexCache)
              : [];
          const issues = checkLeaseRevisionIntegrity({ ...lease, revisions: lease.rentRevisions, indices });
          result.checked++;
          if (issues.length > 0) {
            result.withIssues++;
            result.issues += issues.length;
          }
          const merged = mergeIntegrityIntoCheckError(lease.lastRevisionCheckError, issues);
          if (merged !== lease.lastRevisionCheckError) {
            await prisma.lease.update({
              where: { id: lease.id },
              data: { lastRevisionCheckError: merged, lastRevisionCheckAt: now },
            });
          }
        } catch (err) {
          result.errors.push(`Bail ${lease.id} : ${err instanceof Error ? err.message : "Erreur inconnue"}`);
        }
      }

      if (leases.length < INTEGRITY_BATCH_SIZE) break;
      cursor = leases[leases.length - 1].id;
    }
  } catch (error) {
    console.error("[runRevisionIntegrityChecks]", error);
    result.errors.push(error instanceof Error ? error.message : "Erreur globale");
  }

  return result;
}
