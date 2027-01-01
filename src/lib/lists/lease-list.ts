/**
 * Liste des baux (/baux) : paramètres d'URL, filtre Prisma et tri.
 * Pur (sans accès base) pour être testé ; la requête est dans
 * src/actions/lease-queries.ts (getLeaseList).
 */
import type { LeaseStatus, LeaseType, Prisma } from "@/generated/prisma/client";
import { LEASE_STATUS_LABELS } from "@/lib/labels/lease-status";
import {
  enumFilter,
  idFilter,
  labelKeys,
  parseListQuery,
  tokenSearchClauses,
  type RawSearchParams,
} from "@/lib/list-query";

export const LEASE_TYPE_LABELS: Record<LeaseType, string> = {
  HABITATION: "Habitation",
  MEUBLE: "Meublé",
  ETUDIANT: "Étudiant",
  MOBILITE: "Mobilité",
  COLOCATION: "Colocation",
  SAISONNIER: "Saisonnier",
  LOGEMENT_FONCTION: "Logement fonction",
  ANAH: "ANAH",
  CIVIL: "Civil",
  GLISSANT: "Glissant",
  SOUS_LOCATION: "Sous-location",
  COMMERCIAL_369: "3-6-9",
  DEROGATOIRE: "Dérogatoire",
  PRECAIRE: "Précaire",
  BAIL_PROFESSIONNEL: "Professionnel",
  MIXTE: "Mixte",
  EMPHYTEOTIQUE: "Emphytéotique",
  CONSTRUCTION: "Construction",
  REHABILITATION: "Réhabilitation",
  BRS: "BRS",
  RURAL: "Rural",
};

export const LEASE_LIST_SORTS = ["defaut", "debut", "fin", "loyer", "mensuel", "locataire"] as const;
export type LeaseListSort = (typeof LEASE_LIST_SORTS)[number];

export function parseLeaseListQuery(raw: RawSearchParams) {
  return parseListQuery(raw, {
    sorts: LEASE_LIST_SORTS,
    defaultSort: "defaut",
    defaultOrder: "asc",
    sortDefaultOrders: { debut: "desc", loyer: "desc", mensuel: "desc" },
    filters: {
      statut: enumFilter(labelKeys(LEASE_STATUS_LABELS)),
      type: enumFilter(labelKeys(LEASE_TYPE_LABELS)),
      immeuble: idFilter,
    },
  });
}

export type LeaseListQuery = ReturnType<typeof parseLeaseListQuery>;

function leaseTokenClauses(token: string): Prisma.LeaseWhereInput[] {
  const contains = { contains: token, mode: "insensitive" as const };
  return [
    { leaseNumber: contains },
    { tenant: { is: { lastName: contains } } },
    { tenant: { is: { firstName: contains } } },
    { tenant: { is: { companyName: contains } } },
    { tenant: { is: { displayName: contains } } },
    { lot: { is: { number: contains } } },
    { lot: { is: { building: { is: { name: contains } } } } },
    { lot: { is: { building: { is: { city: contains } } } } },
    { lot: { is: { building: { is: { addressLine1: contains } } } } },
    { leaseLots: { some: { lot: { is: { building: { is: { OR: [
      { name: contains }, { city: contains }, { addressLine1: contains },
    ] } } } } } } },
    // Baux multi-lots : un lot secondaire doit aussi être trouvable.
    { leaseLots: { some: { lot: { is: { number: contains } } } } },
  ];
}

/**
 * Filtre Prisma de la liste des baux : société et baux non supprimés en
 * tête, critères de l'utilisateur sous AND (impossible de les écraser).
 */
export function buildLeaseListWhere(
  societyId: string,
  query: Pick<LeaseListQuery, "q" | "filters">,
): Prisma.LeaseWhereInput {
  if (!societyId) throw new Error("Société requise pour lister les baux");
  const { statut, type, immeuble } = query.filters;
  const and: Prisma.LeaseWhereInput[] = [];
  if (statut) and.push({ status: statut as LeaseStatus });
  if (type) and.push({ leaseType: type as LeaseType });
  if (immeuble) {
    and.push({
      OR: [
        { lot: { is: { buildingId: immeuble } } },
        { leaseLots: { some: { lot: { is: { buildingId: immeuble } } } } },
      ],
    });
  }
  and.push(...tokenSearchClauses(query.q, leaseTokenClauses));
  return { societyId, deletedAt: null, AND: and };
}

export function buildLeaseListOrderBy(
  query: Pick<LeaseListQuery, "sort" | "order">,
): Prisma.LeaseOrderByWithRelationInput[] {
  const { order } = query;
  switch (query.sort) {
    case "debut":
      return [{ startDate: order }, { id: order }];
    case "fin":
      return [{ endDate: order }, { id: order }];
    case "mensuel": return [{ id: order }]; // Ordre final calculé sur les loyers en vigueur.
    case "loyer":
      return [{ currentRentHT: order }, { id: order }];
    case "locataire":
      return [
        { tenant: { companyName: { sort: order, nulls: "last" } } },
        { tenant: { lastName: { sort: order, nulls: "last" } } },
        { id: order },
      ];
    case "defaut":
    default:
      // Baux en cours d'abord (ordre de l'énumération), puis par immeuble et début récent.
      return [
        { status: order },
        { lot: { building: { name: "asc" } } },
        { startDate: "desc" },
        { id: "asc" },
      ];
  }
}

export const LEASE_SORT_OPTIONS = [
  { sort: "defaut", order: "asc", label: "Statut puis immeuble" },
  { sort: "debut", order: "desc", label: "Début (récents d'abord)" },
  { sort: "debut", order: "asc", label: "Début (anciens d'abord)" },
  { sort: "fin", order: "asc", label: "Fin (proches d'abord)" },
  { sort: "mensuel", order: "desc", label: "Mensuel en vigueur (décroissant)" },
  { sort: "mensuel", order: "asc", label: "Mensuel en vigueur (croissant)" },
  { sort: "loyer", order: "desc", label: "Loyer (décroissant)" },
  { sort: "loyer", order: "asc", label: "Loyer (croissant)" },
  { sort: "locataire", order: "asc", label: "Locataire (A → Z)" },
] as const;

/** Plafond de l'export CSV de la liste filtrée. */
export const LEASE_EXPORT_LIMIT = 5000;
