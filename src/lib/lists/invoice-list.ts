/**
 * Registre des factures et des quittances (onglets « Factures » et
 * « Quittances » de /facturation) : paramètres d'URL, filtre Prisma et tri.
 * Pur (sans accès base) pour être testé ; la requête est dans
 * src/actions/invoice-queries.ts (getInvoiceList).
 */
import type { InvoiceStatus, InvoiceType, Prisma } from "@/generated/prisma/client";
import { INVOICE_STATUS_LABELS } from "@/lib/labels/invoice-status";
import {
  amountEquals,
  dateRange,
  enumFilter,
  idFilter,
  isoDateFilter,
  labelKeys,
  parseAmountToken,
  parseListQuery,
  tokenSearchClauses,
  type RawSearchParams,
} from "@/lib/list-query";

export const INVOICE_TYPE_LABELS: Record<InvoiceType, string> = {
  APPEL_LOYER: "Appel loyer",
  QUITTANCE: "Quittance",
  REGULARISATION_CHARGES: "Régul. charges",
  DEPOT_DE_GARANTIE: "Dépôt garantie",
  REFACTURATION: "Refacturation",
  AVOIR: "Avoir",
};

/** Plafond des files de travail (brouillons, à envoyer) chargées en entier. */
export const INVOICE_QUEUE_LIMIT = 500;

/** Plafond de l'export CSV du registre filtré. */
export const INVOICE_EXPORT_LIMIT = 5000;

export const INVOICE_LIST_SORTS = ["echeance", "emission", "numero", "montant"] as const;
export type InvoiceListSort = (typeof INVOICE_LIST_SORTS)[number];

const INVOICE_STATUSES = labelKeys(INVOICE_STATUS_LABELS);
const INVOICE_TYPES = labelKeys(INVOICE_TYPE_LABELS);

/** Registre : factures (hors quittances) ou quittances ; brouillons exclus dans les deux cas. */
export type InvoiceRegister = "factures" | "quittances";

export function parseInvoiceListQuery(raw: RawSearchParams) {
  return parseListQuery(raw, {
    sorts: INVOICE_LIST_SORTS,
    defaultSort: "echeance",
    defaultOrder: "desc",
    sortDefaultOrders: { numero: "asc" },
    filters: {
      statut: enumFilter(INVOICE_STATUSES),
      type: enumFilter(INVOICE_TYPES),
      immeuble: idFilter,
      du: isoDateFilter,
      au: isoDateFilter,
    },
  });
}

export type InvoiceListQuery = ReturnType<typeof parseInvoiceListQuery>;

/** Conditions d'un mot de recherche : numéro, locataire (même parti ou supprimé), lot, immeuble, montant. */
function invoiceTokenClauses(token: string): Prisma.InvoiceWhereInput[] {
  const contains = { contains: token, mode: "insensitive" as const };
  const clauses: Prisma.InvoiceWhereInput[] = [
    { invoiceNumber: contains },
    // Aucun filtre isActive / deletedAt sur le locataire : une facture d'un
    // locataire parti doit rester trouvable.
    { tenant: { is: { lastName: contains } } },
    { tenant: { is: { firstName: contains } } },
    { tenant: { is: { companyName: contains } } },
    { tenant: { is: { displayName: contains } } },
    { lease: { is: { lot: { is: { number: contains } } } } },
    { lease: { is: { lot: { is: { building: { is: { name: contains } } } } } } },
    { building: { is: { name: contains } } },
  ];
  const amount = parseAmountToken(token);
  if (amount !== null) {
    clauses.push({ totalTTC: amountEquals(amount) }, { totalHT: amountEquals(amount) });
  }
  return clauses;
}

/**
 * Filtre Prisma du registre. Le filtre société est posé en tête et tous les
 * critères de l'utilisateur sont rangés sous AND : aucun paramètre d'URL ne
 * peut l'écraser ni l'élargir.
 */
export function buildInvoiceListWhere(
  societyId: string,
  register: InvoiceRegister,
  query: Pick<InvoiceListQuery, "q" | "filters">,
): Prisma.InvoiceWhereInput {
  if (!societyId) throw new Error("Société requise pour lister les factures");
  const { statut, type, immeuble, du, au } = query.filters;
  const and: Prisma.InvoiceWhereInput[] = [
    { status: { not: "BROUILLON" } },
    register === "quittances" ? { invoiceType: "QUITTANCE" } : { invoiceType: { not: "QUITTANCE" } },
  ];
  if (statut) and.push({ status: statut as InvoiceStatus });
  // Dans le registre des factures, le filtre « Quittance » ne ramène rien (c'est l'autre onglet).
  if (type && register === "factures") and.push({ invoiceType: type as InvoiceType });
  if (immeuble) {
    and.push({ OR: [{ buildingId: immeuble }, { lease: { is: { lot: { is: { buildingId: immeuble } } } } }] });
  }
  const due = dateRange(du, au);
  if (due) and.push({ dueDate: due });
  and.push(...tokenSearchClauses(query.q, invoiceTokenClauses));

  return { societyId, AND: and };
}

export function buildInvoiceListOrderBy(
  query: Pick<InvoiceListQuery, "sort" | "order">,
): Prisma.InvoiceOrderByWithRelationInput[] {
  const { order } = query;
  // L'identifiant départage les égalités : pagination stable.
  switch (query.sort) {
    case "emission":
      return [{ issueDate: order }, { id: order }];
    case "numero":
      return [{ invoiceNumber: { sort: order, nulls: "last" } }, { id: order }];
    case "montant":
      return [{ totalTTC: order }, { id: order }];
    case "echeance":
    default:
      return [{ dueDate: order }, { id: order }];
  }
}

export const INVOICE_SORT_OPTIONS = [
  { sort: "echeance", order: "desc", label: "Échéance (récentes d'abord)" },
  { sort: "echeance", order: "asc", label: "Échéance (anciennes d'abord)" },
  { sort: "emission", order: "desc", label: "Émission (récentes d'abord)" },
  { sort: "numero", order: "asc", label: "Numéro (croissant)" },
  { sort: "numero", order: "desc", label: "Numéro (décroissant)" },
  { sort: "montant", order: "desc", label: "Montant TTC (décroissant)" },
  { sort: "montant", order: "asc", label: "Montant TTC (croissant)" },
] as const;
