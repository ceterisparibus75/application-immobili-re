/**
 * Liste des lots (/patrimoine/lots) : paramètres d'URL, filtre Prisma et tri.
 * Pur (sans accès base) pour être testé ; la requête est dans
 * src/actions/lot.ts (getLotList).
 */
import type { LotStatus, LotType, Prisma } from "@/generated/prisma/client";
import { enumFilter, idFilter, labelKeys, parseListQuery, tokenSearchClauses, type RawSearchParams } from "@/lib/list-query";

export const LOT_TYPE_LABELS: Record<LotType, string> = {
  LOCAL_COMMERCIAL: "Local commercial",
  BUREAUX: "Bureaux",
  LOCAL_ACTIVITE: "Local d'activité",
  RESERVE: "Réserve",
  PARKING: "Parking",
  CAVE: "Cave",
  TERRASSE: "Terrasse",
  ENTREPOT: "Entrepôt",
  APPARTEMENT: "Appartement",
  MAISON: "Maison",
  STUDIO: "Studio",
};

export const LOT_STATUS_LABELS: Record<LotStatus, string> = {
  VACANT: "Vacant",
  OCCUPE: "Occupé",
  EN_TRAVAUX: "En travaux",
  RESERVE: "Réservé",
};

export const LOT_LIST_SORTS = ["immeuble", "numero", "surface", "statut"] as const;
export type LotListSort = (typeof LOT_LIST_SORTS)[number];

export function parseLotListQuery(raw: RawSearchParams) {
  return parseListQuery(raw, {
    sorts: LOT_LIST_SORTS,
    defaultSort: "immeuble",
    defaultOrder: "asc",
    sortDefaultOrders: { surface: "desc" },
    filters: {
      statut: enumFilter(labelKeys(LOT_STATUS_LABELS)),
      type: enumFilter(labelKeys(LOT_TYPE_LABELS)),
      immeuble: idFilter,
    },
  });
}

export type LotListQuery = ReturnType<typeof parseLotListQuery>;

function lotTokenClauses(token: string): Prisma.LotWhereInput[] {
  const contains = { contains: token, mode: "insensitive" as const };
  return [
    { number: contains },
    { floor: contains },
    { building: { is: { name: contains } } },
    { building: { is: { addressLine1: contains } } },
    { building: { is: { city: contains } } },
  ];
}

/**
 * Le lot n'a pas de colonne société : le filtre d'accès passe par l'immeuble
 * (`building.societyId`), posé en tête ; critères de l'utilisateur sous AND.
 */
export function buildLotListWhere(
  societyId: string,
  query: Pick<LotListQuery, "q" | "filters">,
): Prisma.LotWhereInput {
  if (!societyId) throw new Error("Société requise pour lister les lots");
  const { statut, type, immeuble } = query.filters;
  const and: Prisma.LotWhereInput[] = [];
  if (statut) and.push({ status: statut as LotStatus });
  if (type) and.push({ lotType: type as LotType });
  if (immeuble) and.push({ buildingId: immeuble });
  and.push(...tokenSearchClauses(query.q, lotTokenClauses));
  return { building: { is: { societyId } }, AND: and };
}

export function buildLotListOrderBy(
  query: Pick<LotListQuery, "sort" | "order">,
): Prisma.LotOrderByWithRelationInput[] {
  const { order } = query;
  switch (query.sort) {
    case "numero":
      return [{ number: order }, { id: order }];
    case "surface":
      return [{ area: order }, { id: order }];
    case "statut":
      return [{ status: order }, { building: { name: "asc" } }, { number: "asc" }, { id: "asc" }];
    case "immeuble":
    default:
      return [{ building: { name: order } }, { number: "asc" }, { id: "asc" }];
  }
}

export const LOT_SORT_OPTIONS = [
  { sort: "immeuble", order: "asc", label: "Immeuble puis numéro" },
  { sort: "numero", order: "asc", label: "Numéro" },
  { sort: "surface", order: "desc", label: "Surface (décroissante)" },
  { sort: "surface", order: "asc", label: "Surface (croissante)" },
  { sort: "statut", order: "asc", label: "Statut" },
] as const;
