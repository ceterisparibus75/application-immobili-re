// Chargement des données des rappels d'indexation (information) — pas de "use server".
// Lecture seule : aucune facture n'est créée ni modifiée.

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { getIndicesForType, revisionLeaseSelect, type IndexCache } from "@/lib/rent-revision-loader";
import { addMonthsClamped, resolveCapTerritory, type RevisionLeaseInput } from "@/lib/rent-revision-proposal";
import { parisToday } from "@/lib/paris-date";
import { INVOICE_NOT_EMITTED_STATUSES } from "@/lib/invoice-outstanding";
import {
  ARREARS_PRESCRIPTION_YEARS,
  computeIndexationArrears,
  type ArrearsInvoiceInput,
  type ArrearsLeaseInput,
  type ArrearsRevisionInput,
  type IndexationArrears,
} from "@/lib/indexation-arrears";

/** Champs du bail nécessaires en plus de revisionLeaseSelect. */
export const arrearsLeaseExtraSelect = {
  paymentFrequency: true,
  exitDate: true,
  rentFreeMonths: true,
  progressiveRent: true,
  amendments: {
    where: { newRentHT: { not: null } },
    orderBy: { effectiveDate: "asc" },
    select: { amendmentNumber: true, effectiveDate: true, newRentHT: true },
  },
  rentSteps: { select: { startDate: true, endDate: true, rentHT: true } },
} satisfies Prisma.LeaseSelect;

const rentLineSelect = { select: { label: true, totalHT: true } } as const;

/** Bail chargé avec les champs du service de révision et des rappels. */
type ArrearsLeaseRecord = RevisionLeaseInput & {
  baseRentHT: number;
  initialIndexValue: number | null;
  initialIndexQuarter: string | null;
  paymentFrequency: string;
  exitDate: Date | null;
  rentFreeMonths: number | null;
  progressiveRent: Prisma.JsonValue | null;
  amendments: Array<{ effectiveDate: Date; newRentHT: number | null; amendmentNumber: number }>;
  rentSteps: Array<{ startDate: Date; endDate?: Date | null; rentHT: number }>;
  lot: { building: { postalCode: string | null } } | null;
  rentRevisions: ArrearsRevisionInput[];
};

export function toArrearsLeaseInput(lease: ArrearsLeaseRecord): ArrearsLeaseInput {
  return {
    ...lease,
    rentSteps: lease.rentSteps.map((s) => ({ startDate: s.startDate, endDate: s.endDate ?? null, rentHT: s.rentHT })),
    territory: resolveCapTerritory(lease.lot?.building?.postalCode),
  };
}

/** Appels de loyer émis (ni brouillon ni annulé) des baux, depuis le début de la prescription (avec leurs avoirs). */
export async function loadArrearsInvoices(
  societyId: string,
  leaseIds: string[],
  now: Date,
): Promise<Map<string, ArrearsInvoiceInput[]>> {
  const byLease = new Map<string, ArrearsInvoiceInput[]>();
  if (leaseIds.length === 0) return byLease;
  // Marge d'un jour : la borne exacte (jour Paris) est appliquée par le calcul.
  const since = addMonthsClamped(parisToday(now), -12 * ARREARS_PRESCRIPTION_YEARS - 1);
  const rows =
    (await prisma.invoice.findMany({
      where: {
        societyId,
        leaseId: { in: leaseIds },
        invoiceType: "APPEL_LOYER",
        status: { notIn: [...INVOICE_NOT_EMITTED_STATUSES] },
        periodStart: { gte: since },
      },
      select: {
        id: true,
        leaseId: true,
        invoiceNumber: true,
        invoiceType: true,
        status: true,
        periodStart: true,
        periodEnd: true,
        lines: rentLineSelect,
        creditNotes: {
          where: { invoiceType: "AVOIR", status: { notIn: [...INVOICE_NOT_EMITTED_STATUSES] } },
          select: { status: true, lines: rentLineSelect },
        },
      },
      orderBy: { periodStart: "asc" },
    })) ?? [];
  for (const row of rows) {
    if (!row.leaseId) continue;
    const list = byLease.get(row.leaseId) ?? [];
    list.push(row);
    byLease.set(row.leaseId, list);
  }
  return byLease;
}

/** Calcule les rappels d'un bail déjà chargé (indices mis en cache entre baux). */
export async function computeArrearsForLeaseRecord(
  lease: ArrearsLeaseRecord & { indexationRegime?: RevisionLeaseInput["indexationRegime"] },
  invoices: ArrearsInvoiceInput[],
  opts: { now: Date; indexCache?: IndexCache },
): Promise<IndexationArrears> {
  const indices =
    lease.indexType && lease.indexType !== "POURCENTAGE_FIXE"
      ? await getIndicesForType(prisma, lease.indexType, opts.indexCache)
      : [];
  return computeIndexationArrears(toArrearsLeaseInput(lease), invoices, lease.rentRevisions, indices, opts.now);
}

/** Charge un bail de la société et calcule ses rappels d'indexation (null si introuvable). */
export async function loadLeaseIndexationArrears(
  societyId: string,
  leaseId: string,
  now: Date = new Date(),
): Promise<IndexationArrears | null> {
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, societyId, deletedAt: null },
    select: { ...revisionLeaseSelect, ...arrearsLeaseExtraSelect },
  });
  if (!lease) return null;
  const invoices = (await loadArrearsInvoices(societyId, [lease.id], now)).get(lease.id) ?? [];
  return computeArrearsForLeaseRecord(lease, invoices, { now });
}

