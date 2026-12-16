/**
 * Liste des immeubles (/patrimoine/immeubles) : paramètres d'URL, filtre
 * Prisma, tri et indicateurs. Pur (sans accès base) pour être testé ; la
 * requête est dans src/actions/building.ts (getBuildingList).
 */
import type { BuildingType, Prisma } from "@/generated/prisma/client";
import { enumFilter, labelKeys, parseListQuery, tokenSearchClauses, type RawSearchParams } from "@/lib/list-query";
import { z } from "zod";
import { escapeLikeWildcards } from "@/lib/prisma-like";

export const BUILDING_TYPE_LABELS: Record<BuildingType, string> = {
  BUREAU: "Bureau",
  COMMERCE: "Commerce",
  MIXTE: "Mixte",
  ENTREPOT: "Entrepôt",
  HABITATION: "Habitation",
  MAISON: "Maison",
};

export const BUILDING_LIST_SORTS = ["nom", "ville", "creation"] as const;
export type BuildingListSort = (typeof BUILDING_LIST_SORTS)[number];

export function parseBuildingListQuery(raw: RawSearchParams) {
  return parseListQuery(raw, {
    sorts: BUILDING_LIST_SORTS,
    defaultSort: "nom",
    defaultOrder: "asc",
    sortDefaultOrders: { creation: "desc" },
    filters: {
      type: enumFilter(labelKeys(BUILDING_TYPE_LABELS)),
      ville: z.string().min(1).max(100),
    },
  });
}

export type BuildingListQuery = ReturnType<typeof parseBuildingListQuery>;

function buildingTokenClauses(token: string): Prisma.BuildingWhereInput[] {
  const contains = { contains: token, mode: "insensitive" as const };
  return [
    { name: contains },
    { addressLine1: contains },
    { addressLine2: contains },
    { city: contains },
    { postalCode: { startsWith: token } },
  ];
}

/** Société en tête, critères de l'utilisateur sous AND. */
export function buildBuildingListWhere(
  societyId: string,
  query: Pick<BuildingListQuery, "q" | "filters">,
): Prisma.BuildingWhereInput {
  if (!societyId) throw new Error("Société requise pour lister les immeubles");
  const { type, ville } = query.filters;
  const and: Prisma.BuildingWhereInput[] = [];
  if (type) and.push({ buildingType: type as BuildingType });
  if (ville) and.push({ city: { equals: escapeLikeWildcards(ville), mode: "insensitive" } });
  and.push(...tokenSearchClauses(query.q, buildingTokenClauses));
  return { societyId, AND: and };
}

export function buildBuildingListOrderBy(
  query: Pick<BuildingListQuery, "sort" | "order">,
): Prisma.BuildingOrderByWithRelationInput[] {
  const { order } = query;
  switch (query.sort) {
    case "ville":
      return [{ city: order }, { name: "asc" }, { id: "asc" }];
    case "creation":
      return [{ createdAt: order }, { id: order }];
    case "nom":
    default:
      return [{ name: order }, { id: order }];
  }
}

export const BUILDING_SORT_OPTIONS = [
  { sort: "nom", order: "asc", label: "Nom (A → Z)" },
  { sort: "nom", order: "desc", label: "Nom (Z → A)" },
  { sort: "ville", order: "asc", label: "Ville" },
  { sort: "creation", order: "desc", label: "Ajout (récents d'abord)" },
] as const;

export interface BuildingKpiInput {
  occupiedLots: number;
  totalLots: number;
  annualRent: number;
  totalCost: number;
  venalValue: number | null;
}

/** Indicateurs du patrimoine sur l'ensemble filtré (toutes pages). */
export function computeBuildingsKpis(buildings: BuildingKpiInput[]) {
  const totalLots = buildings.reduce((s, b) => s + b.totalLots, 0);
  const occupiedLots = buildings.reduce((s, b) => s + b.occupiedLots, 0);
  return {
    buildingCount: buildings.length,
    totalLots,
    occupiedLots,
    occupancyPct: totalLots > 0 ? Math.round((occupiedLots / totalLots) * 100) : 0,
    totalAnnualRent: buildings.reduce((s, b) => s + b.annualRent, 0),
    totalCost: buildings.reduce((s, b) => s + b.totalCost, 0),
    totalVenalValue: buildings.reduce((s, b) => s + (b.venalValue ?? 0), 0),
  };
}
