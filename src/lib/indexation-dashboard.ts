// Données du suivi de /baux/revisions et de l'export du calendrier — pas de "use server".
// Chaque ligne provient du service unique computeRevisionProposal (I15),
// avec un cache d'indices partagé entre tous les baux.

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import {
  computeProposalForLeaseRecord,
  getIndicesForType,
  renewalDatesOf,
  revisionLeaseSelect,
  type IndexCache,
} from "@/lib/rent-revision-loader";
import {
  formatIndexQuarter,
  getEffectiveRevisionFrequency,
  resolveCapTerritory,
  resolveDpeClass,
  type RevisionAlert,
  type RevisionBlockReason,
} from "@/lib/rent-revision-proposal";
import {
  checkLeaseRevisionIntegrity,
  parseRevisionCheckError,
  type LeaseIntegrityIssue,
} from "@/lib/rent-revision-integrity";
import {
  REGIME_LABELS,
  buildRevisionCalendar,
  canGenerateRevision,
  classifyIndexationRow,
  computeIndexationGap,
  isCheckErrorCurrent,
  summarizeIndexationCategories,
  type CalendarLeaseInput,
  type IndexationCategory,
  type IndexationGap,
  type RevisionCalendar,
} from "@/lib/indexation-tracking";
import { getRevisionStatus } from "@/actions/rent-revision-shared";
import { ARREARS_REGIMES } from "@/lib/indexation-arrears";
import { computeArrearsForLeaseRecord, loadArrearsInvoices } from "@/lib/indexation-arrears-loader";

/** Sélection Prisma : champs du service + affichage + cohérence. */
export const indexationDashboardLeaseSelect = {
  ...revisionLeaseSelect,
  paymentFrequency: true,
  tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
  rentRevisions: {
    orderBy: { effectiveDate: "desc" },
    select: {
      ...revisionLeaseSelect.rentRevisions.select,
      previousRentHT: true,
      referenceQuarter: true,
      referenceYear: true,
      validatedAt: true,
      rejectionReason: true,
    },
  },
  // Avenants de loyer (rappels, cohérence) et renouvellements (gel DPE, même
  // clé que revisionLeaseSelect) : les consommateurs du loyer filtrent
  // `rentAmendments` ci-dessous.
  amendments: {
    where: { OR: [{ newRentHT: { not: null } }, { amendmentType: "RENOUVELLEMENT" }] },
    orderBy: { effectiveDate: "asc" },
    select: {
      amendmentNumber: true,
      amendmentType: true,
      effectiveDate: true,
      previousRentHT: true,
      newRentHT: true,
      createdAt: true,
    },
  },
  rentSteps: { select: { startDate: true, endDate: true, rentHT: true } },
  // Rappels d'indexation (information)
  exitDate: true,
  rentFreeMonths: true,
  progressiveRent: true,
} satisfies Prisma.LeaseSelect;

export type IndexationDashboardLease = Prisma.LeaseGetPayload<{ select: typeof indexationDashboardLeaseSelect }>;

export function tenantDisplayName(tenant: IndexationDashboardLease["tenant"]): string {
  return tenant.entityType === "PERSONNE_MORALE"
    ? (tenant.companyName ?? "—")
    : [tenant.firstName, tenant.lastName].filter(Boolean).join(" ") || "—";
}

/** Ligne sérialisable (props d'un composant client). */
export interface IndexationRow {
  leaseId: string;
  tenantName: string;
  lotLabel: string;
  indexType: string;
  regime: string;
  regimeLabel: string;
  regimeIsExplicit: boolean;
  paymentFrequency: string;
  currentRentHT: number;
  baseIndexLabel: string | null;
  scheduledDate: string | null;
  effectiveDate: string | null;
  isDue: boolean;
  timeStatus: { label: string; variant: "destructive" | "warning" | "default" | "secondary" } | null;
  referenceLabel: string | null;
  /** Trimestre de l'indice calculé (contrôle d'aperçu obsolète à la génération) */
  referenceQuarter: string | null;
  estimatedNewRentHT: number | null;
  variationPct: number | null;
  formula: string | null;
  blockReason: RevisionBlockReason | null;
  alerts: RevisionAlert[];
  canGenerate: boolean;
  pending: {
    id: string;
    previousRentHT: number;
    newRentHT: number;
    effectiveDate: string;
    scheduledDate: string | null;
    formula: string | null;
    isStale: boolean;
  } | null;
  lastValidated: {
    id: string;
    effectiveDate: string;
    previousRentHT: number;
    newRentHT: number;
    notifiedAt: string | null;
  } | null;
  lastRevisionCheckAt: string | null;
  /** Motif du dernier contrôle automatique, s'il est toujours d'actualité (I16) */
  checkError: string | null;
  integrityIssues: LeaseIntegrityIssue[];
  gap: IndexationGap;
  /**
   * Rappels d'indexation non facturés, à titre d'information (échelle mobile
   * et contractuel uniquement ; null pour les autres régimes).
   */
  arrears: IndexationArrearsSummary | null;
  categories: IndexationCategory[];
}

export interface IndexationArrearsSummary {
  applicable: boolean;
  reason: string | null;
  totalUnderBilledHT: number;
  totalOverBilledHT: number;
  underBilledCount: number;
  /** Une échéance bloque le calcul (indice manquant…) : total partiel */
  partial: boolean;
}

export interface IndexationDashboardData {
  rows: IndexationRow[];
  counts: Record<IndexationCategory, number>;
  calendar: RevisionCalendar;
  indexCache: IndexCache;
  generatedAt: string;
}

export async function loadIndexationLeases(societyId: string): Promise<IndexationDashboardLease[]> {
  return prisma.lease.findMany({
    where: { societyId, status: "EN_COURS", deletedAt: null, indexType: { not: null } },
    select: indexationDashboardLeaseSelect,
    orderBy: { startDate: "asc" },
  });
}

/** Charge et calcule toutes les données de suivi de l'indexation d'une société. */
export async function loadIndexationDashboard(
  societyId: string,
  opts: { now?: Date; months?: number } = {},
): Promise<IndexationDashboardData> {
  const now = opts.now ?? new Date();
  const indexCache: IndexCache = new Map();
  const leases = await loadIndexationLeases(societyId);
  const arrearsInvoices = await loadArrearsInvoices(
    societyId,
    leases.filter((l) => l.indexType).map((l) => l.id),
    now,
  );

  const rows: IndexationRow[] = [];
  const calendarInputs: CalendarLeaseInput[] = [];

  for (const lease of leases) {
    const proposal = await computeProposalForLeaseRecord(prisma, lease, { now, indexCache });
    const indices =
      lease.indexType && lease.indexType !== "POURCENTAGE_FIXE" ? await getIndicesForType(prisma, lease.indexType, indexCache) : [];
    const tenantName = tenantDisplayName(lease.tenant);
    const lotLabel = `${lease.lot.building.name} — Lot ${lease.lot.number}`;
    const territory = resolveCapTerritory(lease.lot.building.postalCode);
    const rentAmendments = lease.amendments.filter((a) => a.newRentHT != null);

    const integrityIssues = checkLeaseRevisionIntegrity({
      currentRentHT: lease.currentRentHT,
      indexType: lease.indexType,
      baseIndexValue: lease.baseIndexValue,
      baseIndexQuarter: lease.baseIndexQuarter,
      initialIndexValue: lease.initialIndexValue,
      initialIndexQuarter: lease.initialIndexQuarter,
      revisionFrequency: lease.revisionFrequency,
      revisions: lease.rentRevisions,
      amendments: rentAmendments,
      rentSteps: lease.rentSteps,
      indices,
    });

    const gap = computeIndexationGap({
      regime: proposal.regime,
      indexType: lease.indexType,
      baseRentHT: lease.baseRentHT,
      currentRentHT: lease.currentRentHT,
      initialIndexValue: lease.initialIndexValue,
      initialIndexQuarter: lease.initialIndexQuarter,
      fixedAnnualIndexationRate: lease.fixedAnnualIndexationRate,
      fixedRateMode: lease.fixedRateMode,
      paymentFrequency: lease.paymentFrequency,
      schedule: {
        startDate: lease.startDate,
        entryDate: lease.entryDate,
        revisionDateBasis: lease.revisionDateBasis,
        revisionCustomMonth: lease.revisionCustomMonth,
        revisionCustomDay: lease.revisionCustomDay,
        frequencyMonths: getEffectiveRevisionFrequency(proposal.regime, lease.revisionFrequency),
      },
      amendments: rentAmendments,
      indices,
      territory,
      tenantIsSme: lease.tenantIsSme,
      upOnly: lease.indexationUpOnly,
      floorPct: lease.indexationFloorPct,
      capPct: lease.indexationCapPct,
      proposal,
      now,
    });

    const arrears = ARREARS_REGIMES.has(proposal.regime)
      ? await computeArrearsForLeaseRecord(lease, arrearsInvoices.get(lease.id) ?? [], { now, indexCache })
      : null;

    const lastValidated =
      lease.rentRevisions.find((r) => r.status === "VALIDEE" && Math.abs(r.newRentHT - r.previousRentHT) > 0.005) ?? null;
    const { checkError } = parseRevisionCheckError(lease.lastRevisionCheckError);
    const pending = proposal.pendingRevision;
    const dateForStatus = proposal.isDue ? proposal.scheduledDate : proposal.nextScheduledDate;

    const categories = classifyIndexationRow({
      proposal,
      lastValidated,
      integrityIssueCount: integrityIssues.length,
      checkError,
      now,
    });

    rows.push({
      leaseId: lease.id,
      tenantName,
      lotLabel,
      indexType: lease.indexType as string,
      regime: proposal.regime,
      regimeLabel: REGIME_LABELS[proposal.regime],
      regimeIsExplicit: Boolean(lease.indexationRegime),
      paymentFrequency: lease.paymentFrequency,
      currentRentHT: lease.currentRentHT,
      baseIndexLabel:
        lease.indexType === "POURCENTAGE_FIXE"
          ? `${lease.fixedAnnualIndexationRate ?? "?"} %/an`
          : lease.baseIndexQuarter
            ? `${lease.baseIndexQuarter}${lease.baseIndexValue != null ? ` (${lease.baseIndexValue})` : ""}`
            : null,
      scheduledDate: proposal.scheduledDate?.toISOString() ?? null,
      effectiveDate: proposal.effectiveDate?.toISOString() ?? null,
      isDue: proposal.isDue,
      timeStatus: dateForStatus ? getRevisionStatus(dateForStatus, now) : null,
      referenceLabel: proposal.isFixedRate
        ? null
        : proposal.reference
          ? `${formatIndexQuarter(proposal.reference.quarter, proposal.reference.year)} (${proposal.reference.value})`
          : null,
      referenceQuarter:
        proposal.reference && !proposal.isFixedRate
          ? formatIndexQuarter(proposal.reference.quarter, proposal.reference.year)
          : null,
      estimatedNewRentHT: proposal.newRentHT,
      variationPct: proposal.variationPct,
      formula: proposal.formula,
      blockReason: proposal.blockReason,
      alerts: proposal.alerts,
      canGenerate: canGenerateRevision(proposal),
      pending: pending
        ? {
            id: pending.id,
            previousRentHT: pending.previousRentHT,
            newRentHT: pending.newRentHT,
            effectiveDate: pending.effectiveDate.toISOString(),
            scheduledDate: pending.scheduledDate?.toISOString() ?? null,
            formula: pending.formula ?? null,
            isStale: Math.abs(pending.previousRentHT - lease.currentRentHT) > 0.005,
          }
        : null,
      lastValidated: lastValidated
        ? {
            id: lastValidated.id,
            effectiveDate: lastValidated.effectiveDate.toISOString(),
            previousRentHT: lastValidated.previousRentHT,
            newRentHT: lastValidated.newRentHT,
            notifiedAt: lastValidated.notifiedAt?.toISOString() ?? null,
          }
        : null,
      lastRevisionCheckAt: lease.lastRevisionCheckAt?.toISOString() ?? null,
      // Motif obsolète (bail corrigé depuis) ou attente INSEE (déjà affichée) : masqué.
      checkError: isCheckErrorCurrent(checkError, proposal.blockReason?.code ?? null) ? checkError : null,
      integrityIssues,
      gap,
      arrears: arrears
        ? {
            applicable: arrears.applicable,
            reason: arrears.reason,
            totalUnderBilledHT: arrears.totalUnderBilledHT,
            totalOverBilledHT: arrears.totalOverBilledHT,
            underBilledCount: arrears.underBilledCount,
            partial: arrears.computableUntil !== null,
          }
        : null,
      categories,
    });

    const dpe = resolveDpeClass(lease.lot.dpeClass, lease.lot.building.diagnostics);
    calendarInputs.push({
      leaseId: lease.id,
      tenantName,
      lotLabel,
      paymentFrequency: lease.paymentFrequency,
      lease,
      revisions: lease.rentRevisions,
      indices,
      context: {
        dpeClass: dpe.dpeClass,
        dpeSource: dpe.source,
        territory,
        postalCode: lease.lot.building.postalCode,
        renewalDates: renewalDatesOf(lease.amendments),
        naturalPersonLessor: lease.society?.naturalPersonLessor ?? null,
        lastFixationRentHT: lease.baseRentHT,
      },
    });
  }

  rows.sort((a, b) => {
    const da = a.pending?.effectiveDate ?? a.effectiveDate ?? a.scheduledDate;
    const db = b.pending?.effectiveDate ?? b.effectiveDate ?? b.scheduledDate;
    return (da ? Date.parse(da) : Infinity) - (db ? Date.parse(db) : Infinity);
  });

  return {
    rows,
    counts: summarizeIndexationCategories(rows),
    calendar: buildRevisionCalendar(calendarInputs, { now, months: opts.months }),
    indexCache,
    generatedAt: now.toISOString(),
  };
}

/** Calendrier seul (export CSV). */
export async function loadRevisionCalendar(societyId: string, opts: { now?: Date; months?: number } = {}): Promise<RevisionCalendar> {
  return (await loadIndexationDashboard(societyId, opts)).calendar;
}
