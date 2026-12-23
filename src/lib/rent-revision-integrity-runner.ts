// Contrôle de cohérence des révisions exécuté par le cron rent-revisions (M6)
// — pas de "use server" : parcourt toutes les sociétés.
//
// Le résultat est mémorisé sur le bail dans `lastRevisionCheckError`, sur
// une ligne « INTEGRITY: … » distincte du motif de blocage écrit par la
// détection (aucune migration). Le digest quotidien compte ces baux.

import { expiredProvision, rentIssue, linkedLines, provisionCheckSelect } from "./rent-issue-check";
import { addParisDays, toParisDayKey } from "./paris-date";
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
          where: { status: "EN_COURS", deletedAt: null },
          select: {
            id: true,
            currentRentHT: true,
            societyId: true,
            paymentFrequency: true, tenantId:true, startDate:true, entryDate:true, endDate:true, exitDate:true,
            status:true, progressiveRent:true, rentFreeMonths:true,
            chargeProvisions:provisionCheckSelect, tenantHistories:{select:{startDate:true,endDate:true}},
            invoices: {
              where: {
                invoiceType: {in:["APPEL_LOYER","REFACTURATION"]},
                status: { notIn: ["ANNULEE", "BROUILLON"] },
                periodEnd: { gte: new Date(now.getTime() - 366 * 86400000), lte: new Date(now.getTime() + 93 * 86400000) },

              },
              orderBy: { periodStart: "desc" },
              select: {
                creditNotes: { where: { status: { notIn: ["ANNULEE", "BROUILLON"] } }, select: { id: true }, take: 1 },
                invoiceType:true, invoiceNumber:true, societyId: true, tenantId:true, periodStart: true, periodEnd: true,
                lines: { select: { totalHT: true, label:true } },
              },
            },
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
                indexType: true,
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
            rentSteps: { select: { startDate: true, endDate:true, rentHT: true } },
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
          const supplements = (lease.invoices ?? []).filter(i=>i.invoiceType==="REFACTURATION");
          for (const call of lease.invoices ?? []) {
            if (call.invoiceType==="REFACTURATION") continue;
            if (call.societyId !== lease.societyId || call.tenantId !== lease.tenantId || !call.periodStart || !call.periodEnd) continue;
            const message = rentIssue(lease,{periodStart:call.periodStart,periodEnd:call.periodEnd,lines:linkedLines(call,supplements)});
            if (message) issues.push({code:"RENT_CALL_MISMATCH",message:message+(call.creditNotes.length ? " Avoir déjà émis." : "")});
          }
          for (const p of lease.chargeProvisions ?? []) {
            if (!p.endDate || toParisDayKey(p.endDate) < toParisDayKey(addParisDays(now,-30)) || toParisDayKey(p.endDate) > toParisDayKey(addParisDays(now,60))) continue;
            const next = addParisDays(p.endDate,1);
            if ((lease.endDate && lease.endDate < next) || !expiredProvision(lease,next)) continue;
            issues.push({code:"RENT_CALL_MISMATCH",message:"Provision sans relais après le "+toParisDayKey(p.endDate)+". Vérifiez les charges du prochain appel."});
            break;
          }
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
