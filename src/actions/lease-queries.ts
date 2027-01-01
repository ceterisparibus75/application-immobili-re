"use server";

import { leaseFileReference } from "@/lib/lease-file-reference";

import { bankSelection, isBankDocument } from "@/lib/bank-document";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import {
  getOptionalSocietyActionContext,
} from "@/lib/action-society";
import { LEASE_INCLUDE } from "@/actions/lease-shared";
import { leaseDocumentsForDisplay } from "@/lib/lease-documents-for-display";
import { fetchListPage, type RawSearchParams } from "@/lib/list-query";
import {
  buildLeaseListOrderBy,
  buildLeaseListWhere,
  LEASE_EXPORT_LIMIT,
  LEASE_TYPE_LABELS,
  parseLeaseListQuery,
  type LeaseListQuery,
} from "@/lib/lists/lease-list";
import { loadFutureValidatedRevisions, rentInForce } from "@/lib/rent-in-force";
import { LEASE_STATUS_LABELS } from "@/lib/labels/lease-status";
import { monthlyEquivalent } from "@/lib/lease-periodicity";
import { SIGNATURE_STATUS_CHECK_MAX_FAILURES } from "@/lib/signature-transitions";


function withLeaseLink<T extends { id: string; leaseFileUrl: string | null; leaseFileStoragePath: string | null }>(lease: T, societyId: string) {
  return { ...lease, leaseFileStoragePath: null, leaseFileUrl: leaseFileReference("lease", lease.id, societyId, lease.leaseFileStoragePath, lease.leaseFileUrl) || null };
}

export async function getLeases(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return [];

  const leases = await prisma.lease.findMany({
    where: { societyId, deletedAt: null },
    include: LEASE_INCLUDE,
    orderBy: [{ status: "asc" }, { startDate: "desc" }],
    // Plafond défensif : au-delà de 500 baux, utiliser getLeasesPaginated
    take: 500,
  });
  return leases.map(lease => withLeaseLink(lease, societyId));
}

/**
 * Liste des baux paginée côté serveur. Les indicateurs (baux actifs, loyer
 * mensuel HT en vigueur) portent sur l'ensemble filtré, pas sur la page.
 */
async function monthlyOrder(societyId: string, where: Prisma.LeaseWhereInput, query: LeaseListQuery) {
  if (query.sort !== "mensuel") return null;
  const [rows, future] = await Promise.all([
    prisma.lease.findMany({ where, select: { id: true, currentRentHT: true, paymentFrequency: true } }),
    loadFutureValidatedRevisions(societyId),
  ]);
  const sign = query.order === "asc" ? 1 : -1;
  const ids = rows.map(r => ({ id: r.id, amount: monthlyEquivalent(
    rentInForce({ ...r, rentRevisions: future.get(r.id) }), r.paymentFrequency) }))
    .sort((a,b) => sign * (a.amount - b.amount) || a.id.localeCompare(b.id)).map(r => r.id);
  return { ids, future };
}

function restoreOrder<T extends { id: string }>(rows: T[], ids?: string[]) {
  if (!ids) return rows;
  const byId = new Map(rows.map(row => [row.id, row]));
  return ids.flatMap(id => byId.get(id) ?? []);
}

export async function getLeaseList(societyId: string, query: LeaseListQuery) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return null;

  const where = buildLeaseListWhere(societyId, query);
  const orderBy = buildLeaseListOrderBy(query);
  const activeWhere: Prisma.LeaseWhereInput = { AND: [where, { status: "EN_COURS" }] };

  const ranked = await monthlyOrder(societyId, where, query);
  const [list, activeLeases, futureRevisions] = await Promise.all([
    fetchListPage({
      page: query.page,
      pageSize: query.pageSize,
      count: () => prisma.lease.count({ where }),
      find: async ({ skip, take }) => {
        if (!ranked) return prisma.lease.findMany({ where, include: LEASE_INCLUDE, orderBy, skip, take });
        const ids = ranked.ids.slice(skip, skip + take);
        return restoreOrder(await prisma.lease.findMany({ where: { ...where, id: { in: ids } }, include: LEASE_INCLUDE }), ids);
      },
    }),
    // Sélection minimale : loyer en vigueur ramené au mois (révisions futures exclues).
    prisma.lease.findMany({ where: activeWhere, select: { id: true, currentRentHT: true, paymentFrequency: true } }),
    ranked?.future ?? loadFutureValidatedRevisions(societyId),
  ]);

  const totalMensuel = activeLeases.reduce(
    (sum, lease) =>
      sum +
      monthlyEquivalent(
        rentInForce({ currentRentHT: lease.currentRentHT, rentRevisions: futureRevisions.get(lease.id) }),
        lease.paymentFrequency,
      ),
    0,
  );

  return { ...list, data: list.data.map(lease => withLeaseLink(lease, societyId)), activeCount: activeLeases.length, totalMensuel, futureRevisions };
}

/** Lignes CSV de la liste filtrée (mêmes paramètres d'URL que la liste affichée). */
export async function exportLeaseList(societyId: string, rawParams: RawSearchParams, tranche = 0) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return { rows: [], truncated: false };
  const query = parseLeaseListQuery(rawParams);
  if (!Number.isSafeInteger(tranche) || tranche < 0 || tranche > 400000) throw Error("Tranche invalide");
  const skip = LEASE_EXPORT_LIMIT * tranche;
  const where = buildLeaseListWhere(societyId, query);
  const ranked = await monthlyOrder(societyId, where, query);
  const ids = ranked?.ids.slice(skip, skip + LEASE_EXPORT_LIMIT + 1);
  const [selected, futureRevisions] = await Promise.all([
    prisma.lease.findMany({
      where: ids ? { ...where, id: { in: ids } } : where,
      skip: ids ? 0 : skip,
      orderBy: buildLeaseListOrderBy(query),
      take: LEASE_EXPORT_LIMIT + 1,
      select: {
        id: true,
        leaseNumber: true,
        paymentFrequency: true,
        leaseType: true,
        status: true,
        startDate: true,
        endDate: true,
        currentRentHT: true,
        tenant: { select: { entityType: true, displayName: true, companyName: true, firstName: true, lastName: true } },
        lot: { select: { number: true, building: { select: { name: true } } } },
        leaseLots: { select: { lot: { select: { number: true } } }, orderBy: { isPrimary: "desc" } },
      },
    }),
    ranked?.future ?? loadFutureValidatedRevisions(societyId),
  ]);
  const leases = restoreOrder(selected, ids);
  const truncated = leases.length > LEASE_EXPORT_LIMIT;
  const rows = leases.slice(0, LEASE_EXPORT_LIMIT).map((l) => {
    const currentRentHT = rentInForce({ currentRentHT: l.currentRentHT, rentRevisions: futureRevisions.get(l.id) });
    return {
      tenantName:
        l.tenant.entityType === "PERSONNE_MORALE"
          ? (l.tenant.companyName ?? "—")
          : `${l.tenant.firstName ?? ""} ${l.tenant.lastName ?? ""}`.trim() || "—",
      building: l.lot.building.name,
      lotNumber: l.leaseLots.length > 1 ? l.leaseLots.map((ll) => ll.lot.number).join(" + ") : l.lot.number,
      leaseType: LEASE_TYPE_LABELS[l.leaseType] ?? l.leaseType,
      status: LEASE_STATUS_LABELS[l.status] ?? l.status,
      startDate: l.startDate.toLocaleDateString("fr-FR"),
      endDate: l.endDate ? l.endDate.toLocaleDateString("fr-FR") : "",
      currentRentHT,
      leaseNumber: l.leaseNumber ?? "",
      displayName: l.tenant.displayName?.trim() ?? "",
      paymentFrequency: l.paymentFrequency,
      monthlyRentHT: monthlyEquivalent(currentRentHT, l.paymentFrequency),
    };
  });
  return { rows, truncated };
}

export async function getLeasesPaginated(
  societyId: string,
  opts: { page?: number; pageSize?: number; status?: string; search?: string } = {}
) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return { data: [], total: 0, page: 1, pageSize: 50 };

  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 50));
  const skip = (page - 1) * pageSize;

  const where: Prisma.LeaseWhereInput = { societyId, deletedAt: null };
  if (opts.status) where.status = opts.status as never;
  if (opts.search) {
    where.OR = [
      { tenant: { firstName: { contains: opts.search, mode: "insensitive" } } },
      { tenant: { lastName: { contains: opts.search, mode: "insensitive" } } },
      { tenant: { companyName: { contains: opts.search, mode: "insensitive" } } },
      { lot: { number: { contains: opts.search, mode: "insensitive" } } },
    ];
  }

  const [data, total] = await prisma.$transaction([
    prisma.lease.findMany({
      where,
      include: LEASE_INCLUDE,
      orderBy: [{ status: "asc" }, { startDate: "desc" }],
      take: pageSize,
      skip,
    }),
    prisma.lease.count({ where }),
  ]);

  return { data: data.map(lease => withLeaseLink(lease, societyId)), total, page, pageSize };
}

/**
 * Genere un numero de bail incrementale pour une societe.
 * Format: {PREFIX}-{ANNEE}-{NUMERO} (ex: BAIL-2026-0001)
 */

export async function getLeaseById(societyId: string, leaseId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return null;

  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, societyId, deletedAt: null },
    include: {
      // Durée de reconduction tacite d'un bail vide (art. 10, décision du 16/12/2026).
      society: { select: { naturalPersonLessor: true } },
      lot: {
        include: {
          building: {
            select: { id: true, name: true, city: true, postalCode: true },
          },
        },
      },
      leaseLots: {
        include: {
          lot: {
            include: {
              building: {
                select: { id: true, name: true, city: true, postalCode: true },
              },
            },
          },
        },
        orderBy: { isPrimary: "desc" },
      },
      tenant: true,
      tenantHistories: {
        orderBy: { startDate: "asc" },
        include: {
          tenant: {
            select: {
              id: true,
              entityType: true,
              companyName: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
          transferDocument: {
            select: { id: true, fileUrl: true, ...bankSelection },
          },
        },
      },
      managingContact: {
        select: { id: true, name: true, company: true, email: true, phone: true, mobile: true },
      },
      rentRevisions: { orderBy: { effectiveDate: "desc" }, take: 10 },
      invoices: {
        orderBy: { createdAt: "desc" },
        take: 6,
        select: {
          id: true,
          invoiceType: true,
          status: true,
          totalHT: true,
          dueDate: true,
          invoiceNumber: true,
        },
      },
      chargeProvisions: {
        orderBy: { startDate: "asc" },
        select: {
          id: true,
          label: true,
          monthlyAmount: true,
          vatRate: true,
          startDate: true,
          endDate: true,
          isActive: true,
        },
      },
      amendments: {
        orderBy: { amendmentNumber: "desc" },
        select: {
          id: true,
          amendmentNumber: true,
          effectiveDate: true,
          description: true,
          amendmentType: true,
          previousRentHT: true,
          newRentHT: true,
          previousEndDate: true,
          newEndDate: true,
          createdAt: true,
          documentId: true,
          document: {
            select: { id: true, fileUrl: true, ...bankSelection },
          },
          otherChanges: true,
        },
      },
      documents: {
        where: { category: "avenant" },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          fileUrl: true, ...bankSelection,
          description: true,
          createdAt: true,
        },
      },
      signatureRequests: {
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          status: true,
          signerEmail: true,
          signerName: true,
          documentName: true,
          createdAt: true,
          signedAt: true,
          declinedAt: true,
          voidedAt: true,
          sendError: true,
          envelopeId: true,
          statusCheckFailures: true,
          signedDocumentId: true,
          signedDocumentUrl: true,
          signedDocumentError: true,
        },
      },
      leaseTemplate: {
        select: { id: true, name: true, leaseType: true },
      },
      rentSteps: {
        orderBy: { position: "asc" },
        select: {
          id: true,
          label: true,
          startDate: true,
          endDate: true,
          rentHT: true,
          chargesHT: true,
          position: true,
        },
      },
      inspections: {
        orderBy: { performedAt: "desc" },
        take: 5,
        select: {
          id: true,
          type: true,
          performedAt: true,
          performedBy: true,
        },
      },
      legalEvents: {
        orderBy: { eventDate: "desc" },
        take: 10,
        select: {
          id: true,
          type: true,
          title: true,
          description: true,
          eventDate: true,
          status: true,
        },
      },
      _count: {
        select: {
          invoices: true,
          rentRevisions: true,
          inspections: true,
          amendments: true,
          rentSteps: true,
          legalEvents: true,
          tenantHistories: true,
        },
      },
    },
  });
  if (!lease) return null;
  const admin = await getOptionalSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "baux", permission: "read" });
  const project = (doc: (typeof lease.amendments)[number]["document"]) =>
    doc && (admin?.userId === context.userId || !isBankDocument(doc))
      ? { id: doc.id, fileName: doc.fileName, storagePath: null, fileUrl: leaseFileReference("document", doc.id, societyId, doc.storagePath, doc.fileUrl) }
      : null;
  // Action serveur appelable depuis le navigateur : l'identifiant d'enveloppe
  // DocuSign n'est jamais renvoyé (relecture R13), seulement sa présence
  // (A557, « envoi incertain ») et l'arrêt de la vérification automatique (A558).
  return {
    ...withLeaseLink(lease, societyId),
    tenantHistories: lease.tenantHistories?.map(h => ({ ...h, transferDocument: project(h.transferDocument) })),
    amendments: lease.amendments?.map(a => ({ ...a, document: project(a.document) })),
    documents: lease.documents?.flatMap(doc => {
      const visible = project(doc);
      return visible ? [{ ...visible, description: doc.description, createdAt: doc.createdAt }] : [];
    }),
    signatureRequests: (lease.signatureRequests ?? []).map(({ envelopeId, statusCheckFailures, ...request }) => ({
      ...request,
      envelopeAttached: Boolean(envelopeId),
      statusCheckAbandoned: (statusCheckFailures ?? 0) >= SIGNATURE_STATUS_CHECK_MAX_FAILURES,
    })),
  };
}

export async function getLeaseFinancialSummary(societyId: string, leaseId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return null;

  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, societyId, deletedAt: null },
    select: { tenantId: true },
  });
  if (!lease) return null;

  const [invoices, adjustments] = await Promise.all([
    prisma.invoice.findMany({
      where: {
        tenantId: lease.tenantId,
        societyId,
        invoiceType: { not: "QUITTANCE" },
        status: { notIn: ["ANNULEE", "BROUILLON"] },
      },
      select: {
        id: true,
        totalHT: true,
        totalTTC: true,
        invoiceType: true,
        status: true,
        payments: {
          select: { amount: true },
        },
      },
    }),
    prisma.tenantBalanceAdjustment.findMany({
      where: { tenantId: lease.tenantId, societyId },
      select: { amount: true },
    }),
  ]);

  const totalFactureHT = invoices
    .filter((inv) => inv.invoiceType !== "AVOIR")
    .reduce((sum, inv) => sum + inv.totalHT, 0);
  const totalFactureTTC = invoices
    .filter((inv) => inv.invoiceType !== "AVOIR")
    .reduce((sum, inv) => sum + inv.totalTTC, 0);
  const totalAvoir = invoices
    .filter((inv) => inv.invoiceType === "AVOIR")
    .reduce((sum, inv) => sum + Math.abs(inv.totalTTC), 0);
  const totalEncaisse = invoices.reduce(
    (sum, inv) => sum + inv.payments.reduce((s, p) => s + p.amount, 0),
    0
  );

  let tenantBalance = adjustments.reduce((sum, adjustment) => sum + adjustment.amount, 0);
  for (const inv of invoices) {
    const paid = inv.payments.reduce((s, p) => s + p.amount, 0);
    if (inv.invoiceType === "AVOIR") {
      tenantBalance -= Math.abs(inv.totalTTC);
    } else {
      tenantBalance += inv.totalTTC - paid;
    }
  }
  tenantBalance = Math.round(tenantBalance * 100) / 100;

  const totalImpaye = Math.max(0, tenantBalance);
  const nbFactures = invoices.length;
  const nbImpayees = invoices.filter((inv) => ["EN_RETARD", "RELANCEE", "LITIGIEUX"].includes(inv.status)).length;

  return { totalFactureHT, totalFactureTTC, totalAvoir, totalEncaisse, totalImpaye, tenantBalance, nbFactures, nbImpayees };
}

/** Relire la référence courante en cas de rafraîchissement contradictoire après dépôt. */
export async function getCurrentLeasePdf(societyId: string, leaseId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return null;
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, societyId, deletedAt: null },
    select: { id: true, leaseFileUrl: true, leaseFileStoragePath: true },
  });
  if (!lease) return null;
  const href = withLeaseLink(lease, societyId).leaseFileUrl;
  if (href) return href;
  const documents = await getLeaseDocuments(societyId, leaseId);
  return documents.find(doc => doc.category === "bail")?.fileUrl || null;
}

export async function getLeaseDocuments(societyId: string, leaseId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return [];

  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, societyId, deletedAt: null },
    select: { tenantId: true, lotId: true },
  });
  if (!lease) return [];

  const docs = await leaseDocumentsForDisplay(prisma, societyId, leaseId, lease);
  const admin = await getOptionalSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "baux", permission: "read" });
  return docs.filter(doc => admin?.userId === context.userId || !isBankDocument(doc))
    .map(({ id, fileName, storagePath, description, category, createdAt, fileSize, fileUrl }) => ({
      id, fileName, storagePath: null, description, category, createdAt, fileSize, fileUrl: leaseFileReference("document", id, societyId, storagePath, fileUrl),
    }));
}

export async function getRentSteps(societyId: string, leaseId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
  if (!context) return [];

  return prisma.leaseRentStep.findMany({
    where: { leaseId, lease: { societyId, deletedAt: null } },
    orderBy: { position: "asc" },
  });
}
