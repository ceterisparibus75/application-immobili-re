"use server";

import { readInScope } from "@/lib/reprise-scope";
import { invoicesToSendWhere } from "@/lib/invoice-queue-filters";
import { prisma } from "@/lib/prisma";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import type { Prisma } from "@/generated/prisma/client";
import { fetchListPage, type RawSearchParams } from "@/lib/list-query";
import {
  buildInvoiceListOrderBy,
  buildInvoiceListWhere,
  INVOICE_EXPORT_LIMIT,
  INVOICE_QUEUE_LIMIT,
  parseInvoiceListQuery,
  type InvoiceListQuery,
  type InvoiceRegister,
} from "@/lib/lists/invoice-list";
import { roundCurrency } from "@/lib/invoice-kpis";

const INVOICE_INCLUDE = {
  tenant: {
    select: {
      id: true,
      entityType: true,
      displayName: true,
      companyName: true,
      firstName: true,
      lastName: true,
      email: true,
      billingEmail: true,
    },
  },
  lease: {
    include: {
      lot: {
        include: {
          building: {
            select: { id: true, name: true },
          },
        },
      },
    },
  },
  building: { select: { id: true, name: true } },
  creditNoteFor: { select: { invoiceNumber: true } },
  _count: { select: { payments: true } },
} as const;

export async function getInvoices(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "facturation", permission: "read" });
  if (!context) return [];

  return prisma.invoice.findMany({
    where: { societyId },
    include: INVOICE_INCLUDE,
    orderBy: [{ dueDate: "desc" }],
    // Plafond défensif : au-delà de 500 factures, utiliser getInvoicesPaginated
    take: 500,
  });
}

/**
 * Registre paginé côté serveur (onglets Factures / Quittances) : recherche,
 * filtres, tri et pagination appliqués en base ; aucune facture n'est hors
 * d'atteinte, quelle que soit son ancienneté.
 */
export async function getInvoiceList(
  societyId: string,
  register: InvoiceRegister,
  query: InvoiceListQuery,
) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "facturation", permission: "read" });
  if (!context) return { data: [], total: 0, page: 1, pageSize: query.pageSize, totalPages: 1, totalTTC: 0 };

  const where = buildInvoiceListWhere(societyId, register, query);
  const orderBy = buildInvoiceListOrderBy(query);
  const [list, sums] = await Promise.all([
    fetchListPage({
      page: query.page,
      pageSize: query.pageSize,
      count: () => prisma.invoice.count({ where }),
      find: ({ skip, take }) =>
        prisma.invoice.findMany({ where, include: INVOICE_INCLUDE, orderBy, skip, take }),
    }),
    // Total TTC de l'ensemble filtré (toutes pages), pas seulement de la page affichée.
    prisma.invoice.aggregate({ where, _sum: { totalTTC: true } }),
  ]);
  return { ...list, totalTTC: roundCurrency(sums._sum.totalTTC ?? 0) };
}

/**
 * Files de travail et indicateurs de la page Facturation, calculés en base
 * sur toutes les factures de la société (plus de plafond de 500 factures).
 */
export async function getFacturationOverview(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "facturation", permission: "read" });
  if (!context) return null;

  const toSendWhere = invoicesToSendWhere(societyId);
  const draftsWhere: Prisma.InvoiceWhereInput = { societyId, status: "BROUILLON" };

  const [invoiceCount, billed, drafts, draftsCount, toSend, toSendCount, toSendKpiCount] = await Promise.all([
    prisma.invoice.count({ where: { societyId } }),
    // « Total TTC facturé » : même règle que isIssuedInvoiceForBillingKpi.
    prisma.invoice.aggregate({
      where: {
        societyId,
        invoiceType: { notIn: ["AVOIR", "QUITTANCE"] },
        status: { notIn: ["BROUILLON", "ANNULEE"] },
      },
      _sum: { totalTTC: true },
    }),
    prisma.invoice.findMany({
      where: draftsWhere,
      include: INVOICE_INCLUDE,
      orderBy: [{ dueDate: "desc" }, { id: "desc" }],
      take: INVOICE_QUEUE_LIMIT,
    }),
    prisma.invoice.count({ where: draftsWhere }),
    prisma.invoice.findMany({
      where: toSendWhere,
      include: INVOICE_INCLUDE,
      orderBy: [{ dueDate: "asc" }, { id: "asc" }],
      take: INVOICE_QUEUE_LIMIT,
    }),
    prisma.invoice.count({ where: toSendWhere }),
    // Indicateur « À envoyer (validées) » : avoirs exclus, comme auparavant.
    prisma.invoice.count({ where: { ...toSendWhere, invoiceType: { notIn: ["QUITTANCE", "AVOIR"] } } }),
  ]);

  return {
    invoiceCount,
    totalTTC: roundCurrency(billed._sum.totalTTC ?? 0),
    drafts,
    draftsCount,
    toSend,
    toSendCount,
    toSendKpiCount,
  };
}

/** Lignes CSV du registre filtré (mêmes paramètres d'URL que la liste affichée). */
export async function exportInvoiceList(
  societyId: string,
  register: InvoiceRegister,
  rawParams: RawSearchParams,
) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "facturation", permission: "read" });
  if (!context) return { rows: [], truncated: false };
  const query = parseInvoiceListQuery(rawParams);
  const where = buildInvoiceListWhere(societyId, register, query);
  const invoices = await prisma.invoice.findMany({
    where,
    orderBy: buildInvoiceListOrderBy(query),
    take: INVOICE_EXPORT_LIMIT + 1,
    select: {
      invoiceNumber: true,
      status: true,
      invoiceType: true,
      issueDate: true,
      dueDate: true,
      totalHT: true,
      totalTTC: true,
      tenant: { select: { entityType: true, companyName: true, firstName: true, lastName: true } },
      lease: { select: { lot: { select: { number: true, building: { select: { name: true } } } } } },
      building: { select: { name: true } },
    },
  });
  const truncated = invoices.length > INVOICE_EXPORT_LIMIT;
  const rows = invoices.slice(0, INVOICE_EXPORT_LIMIT).map((inv) => ({
    invoiceNumber: inv.invoiceNumber,
    status: inv.status,
    invoiceType: inv.invoiceType,
    tenantName:
      inv.tenant.entityType === "PERSONNE_MORALE"
        ? (inv.tenant.companyName ?? "—")
        : `${inv.tenant.firstName ?? ""} ${inv.tenant.lastName ?? ""}`.trim() || "—",
    building: inv.lease?.lot?.building?.name ?? inv.building?.name ?? "—",
    lot: inv.lease?.lot?.number ?? "",
    issueDate: inv.issueDate.toLocaleDateString("fr-FR"),
    dueDate: inv.dueDate.toLocaleDateString("fr-FR"),
    totalHT: inv.totalHT,
    totalTTC: inv.totalTTC,
  }));
  return { rows, truncated };
}

export async function getInvoicesPaginated(
  societyId: string,
  opts: { page?: number; pageSize?: number; status?: string; search?: string } = {}
) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "facturation", permission: "read" });
  if (!context) return { data: [], total: 0, page: 1, pageSize: 50 };

  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 50));
  const skip = (page - 1) * pageSize;

  const where: Prisma.InvoiceWhereInput = { societyId };
  if (opts.status) where.status = opts.status as never;
  if (opts.search) {
    where.OR = [
      { invoiceNumber: { contains: opts.search, mode: "insensitive" } },
      { tenant: { firstName: { contains: opts.search, mode: "insensitive" } } },
      { tenant: { lastName: { contains: opts.search, mode: "insensitive" } } },
      { tenant: { companyName: { contains: opts.search, mode: "insensitive" } } },
    ];
  }

  const [data, total] = await prisma.$transaction([
    prisma.invoice.findMany({
      where,
      include: INVOICE_INCLUDE,
      orderBy: [{ dueDate: "desc" }],
      take: pageSize,
      skip,
    }),
    prisma.invoice.count({ where }),
  ]);

  return { data, total, page, pageSize };
}

export async function getInvoiceById(societyId: string, invoiceId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "facturation", permission: "read" });
  if (!context) return null;

  return readInScope(societyId, (db) => db.invoice.findFirst({
    where: { id: invoiceId, societyId },
    include: {
      tenant: {
        include: {
          sepaMandates: {
            where: { status: "ACTIVE" },
            select: { id: true, mandateReference: true, ibanLast4: true },
            take: 1,
          },
        },
      },
      society: {
        select: {
          name: true,
          legalForm: true,
          siret: true,
          email: true,
          vatNumber: true,
          vatRegime: true,
          logoUrl: true,
          legalMentions: true,
          addressLine1: true,
          addressLine2: true,
          city: true,
          postalCode: true,
          country: true,
          phone: true,
          shareCapital: true,
          signatoryName: true,
          bankName: true,
          stripeConnectId: true,
          stripeConnectStatus: true,
        },
      },
      lease: {
        select: {
          id: true,
          updatedAt: true,
          leaseType: true,
          lot: {
            select: {
              id: true,
              number: true,
              building: {
                select: {
                  name: true,
                  addressLine1: true,
                  postalCode: true,
                  city: true,
                  country: true,
                },
              },
            },
          },
        },
      },
      building: { select: { id: true, name: true, addressLine1: true, postalCode: true, city: true } },
      lines: true,
      payments: { orderBy: { paidAt: "desc" } },
      creditNoteFor: { select: { id: true, invoiceNumber: true } },
      creditNotes: { select: { id: true, invoiceNumber: true, totalTTC: true, status: true, invoiceType: true } },
    },
  }));
}

/**
 * Retourne les baux actifs avec les infos nécessaires pour la facturation.
 */
export async function getActiveLeasesForInvoicing(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "facturation", permission: "read" });
  if (!context) return [];

  return prisma.lease.findMany({
    where: { societyId, status: "EN_COURS" },
    select: {
      id: true,
      startDate: true,
      paymentFrequency: true,
      billingTerm: true,
      currentRentHT: true,
      baseRentHT: true,
      vatApplicable: true,
      vatRate: true,
      rentFreeMonths: true,
      progressiveRent: true,
      rentSteps: {
        orderBy: { position: "asc" as const },
        select: { startDate: true, endDate: true, rentHT: true },
      },
      tenant: {
        select: {
          id: true,
          entityType: true,
          displayName: true,
          companyName: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          mobile: true,
        },
      },
      lot: {
        select: {
          number: true,
          building: { select: { name: true, city: true } },
        },
      },
    },
    orderBy: [
      { lot: { building: { name: "asc" } } },
      { tenant: { lastName: "asc" } },
    ],
  });
}

/**
 * Récupère les données d'un bail pour pré-remplir le formulaire de facturation.
 */
export async function getLeaseForInvoice(societyId: string, leaseId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "facturation", permission: "read" });
  if (!context) return null;

  return prisma.lease.findFirst({
    where: { id: leaseId, societyId, status: "EN_COURS" },
    select: {
      id: true,
      startDate: true,
      paymentFrequency: true,
      billingTerm: true,
      currentRentHT: true,
      vatApplicable: true,
      vatRate: true,
      rentFreeMonths: true,
      progressiveRent: true,
      rentSteps: {
        orderBy: { position: "asc" as const },
        select: { startDate: true, endDate: true, rentHT: true },
      },
      tenantId: true,
      tenant: {
        select: {
          id: true,
          entityType: true,
          displayName: true,
          companyName: true,
          firstName: true,
          lastName: true,
        },
      },
      lot: {
        select: {
          number: true,
          building: { select: { name: true, city: true } },
        },
      },
    },
  });
}
