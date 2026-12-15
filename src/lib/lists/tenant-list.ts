/**
 * Liste des locataires (/locataires) : paramètres d'URL, filtre Prisma et tri.
 * Pur (sans accès base) pour être testé ; la requête est dans
 * src/actions/tenant-queries.ts (getTenantsPaginated).
 */
import type { Prisma } from "@/generated/prisma/client";
import { enumFilter, parseListQuery, tokenSearchClauses, type RawSearchParams } from "@/lib/list-query";

export const TENANT_LIST_SORTS = ["nom", "risque", "connexion", "creation"] as const;
export type TenantListSort = (typeof TENANT_LIST_SORTS)[number];

export const TENANT_STATUS_FILTERS = ["active", "inactive"] as const;
export const TENANT_DOSSIER_FILTERS = ["complete", "missing", "critical"] as const;
export const TENANT_TYPE_FILTERS = ["PERSONNE_PHYSIQUE", "PERSONNE_MORALE"] as const;
export const TENANT_PORTAL_FILTERS = [
  "active",
  "no_access",
  "pending",
  "never_connected",
  "recent",
  "inactive_30",
  "inactive_90",
] as const;

export function parseTenantListQuery(raw: RawSearchParams) {
  return parseListQuery(raw, {
    sorts: TENANT_LIST_SORTS,
    defaultSort: "nom",
    defaultOrder: "asc",
    sortDefaultOrders: { risque: "desc", connexion: "desc", creation: "desc" },
    filters: {
      statut: enumFilter(TENANT_STATUS_FILTERS),
      dossier: enumFilter(TENANT_DOSSIER_FILTERS),
      type: enumFilter(TENANT_TYPE_FILTERS),
      portail: enumFilter(TENANT_PORTAL_FILTERS),
    },
    // Anciennes adresses (DataTable) : search, pageSize, filter_*.
    aliases: {
      q: ["search"],
      taille: ["pageSize"],
      statut: ["filter_status"],
      dossier: ["filter_dossier"],
      type: ["filter_entityType"],
      portail: ["filter_portal"],
    },
  });
}

export type TenantListQuery = ReturnType<typeof parseTenantListQuery>;

function tenantTokenClauses(token: string): Prisma.TenantWhereInput[] {
  const contains = { contains: token, mode: "insensitive" as const };
  return [
    { firstName: contains },
    { lastName: contains },
    { companyName: contains },
    { displayName: contains },
    { email: contains },
  ];
}

/**
 * Filtre Prisma de la liste des locataires : société et fiches non
 * supprimées en tête, critères de l'utilisateur sous AND.
 */
export function buildTenantListWhere(
  societyId: string,
  query: Pick<TenantListQuery, "q" | "filters">,
  now: Date = new Date(),
): Prisma.TenantWhereInput {
  if (!societyId) throw new Error("Société requise pour lister les locataires");
  const { statut, dossier, type, portail } = query.filters;
  const andClauses: Prisma.TenantWhereInput[] = [...tokenSearchClauses(query.q, tenantTokenClauses)];

  if (statut === "active") andClauses.push({ isActive: true });
  else if (statut === "inactive") andClauses.push({ isActive: false });

  if (type) andClauses.push({ entityType: type });

  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  if (portail === "active") {
    andClauses.push({ portalAccess: { is: { isActive: true } } });
  } else if (portail === "no_access") {
    andClauses.push({ OR: [{ portalAccess: { is: null } }, { portalAccess: { is: { isActive: false } } }] });
  } else if (portail === "pending") {
    andClauses.push({ portalAccess: { is: { isActive: true, activationCode: { not: null } } } });
  } else if (portail === "never_connected") {
    andClauses.push({ portalAccess: { is: { isActive: true, lastLoginAt: null } } });
  } else if (portail === "recent") {
    andClauses.push({ portalAccess: { is: { isActive: true, lastLoginAt: { gte: thirtyDaysAgo } } } });
  } else if (portail === "inactive_30") {
    andClauses.push({ portalAccess: { is: { isActive: true, lastLoginAt: { lt: thirtyDaysAgo } } } });
  } else if (portail === "inactive_90") {
    andClauses.push({ portalAccess: { is: { isActive: true, lastLoginAt: { lt: ninetyDaysAgo } } } });
  }

  if (dossier === "complete") {
    andClauses.push({
      NOT: { email: { contains: "a-renseigner", mode: "insensitive" } },
    });
    andClauses.push({
      OR: [
        {
          AND: [
            { entityType: "PERSONNE_MORALE" },
            { companyName: { not: null } },
            { companyName: { not: "" } },
            { companyLegalForm: { not: null } },
            { companyLegalForm: { not: "" } },
            { siret: { not: null } },
            { siret: { not: "" } },
            { companyAddress: { not: null } },
            { companyAddress: { not: "" } },
            { legalRepName: { not: null } },
            { legalRepName: { not: "" } },
            { OR: [
              { AND: [{ phone: { not: null } }, { phone: { not: "" } }] },
              { AND: [{ mobile: { not: null } }, { mobile: { not: "" } }] },
            ] },
          ],
        },
        {
          AND: [
            { entityType: "PERSONNE_PHYSIQUE" },
            { firstName: { not: null } },
            { firstName: { not: "" } },
            { lastName: { not: null } },
            { lastName: { not: "" } },
            { personalAddress: { not: null } },
            { personalAddress: { not: "" } },
            { OR: [
              { AND: [{ phone: { not: null } }, { phone: { not: "" } }] },
              { AND: [{ mobile: { not: null } }, { mobile: { not: "" } }] },
            ] },
          ],
        },
      ],
    });
  } else if (dossier === "critical") {
    andClauses.push({
      OR: [
        { email: { contains: "a-renseigner", mode: "insensitive" } },
        { entityType: "PERSONNE_MORALE", companyName: null },
        { entityType: "PERSONNE_MORALE", companyName: "" },
        { entityType: "PERSONNE_MORALE", siret: null },
        { entityType: "PERSONNE_MORALE", siret: "" },
        { entityType: "PERSONNE_MORALE", companyAddress: null },
        { entityType: "PERSONNE_MORALE", companyAddress: "" },
        { entityType: "PERSONNE_PHYSIQUE", firstName: null },
        { entityType: "PERSONNE_PHYSIQUE", firstName: "" },
        { entityType: "PERSONNE_PHYSIQUE", lastName: null },
        { entityType: "PERSONNE_PHYSIQUE", lastName: "" },
        { entityType: "PERSONNE_PHYSIQUE", personalAddress: null },
        { entityType: "PERSONNE_PHYSIQUE", personalAddress: "" },
      ],
    });
  } else if (dossier === "missing") {
    andClauses.push({
      OR: [
        { email: { contains: "a-renseigner", mode: "insensitive" } },
        { phone: null },
        { phone: "" },
        { mobile: null },
        { mobile: "" },
        { entityType: "PERSONNE_MORALE", companyName: null },
        { entityType: "PERSONNE_MORALE", companyName: "" },
        { entityType: "PERSONNE_MORALE", companyLegalForm: null },
        { entityType: "PERSONNE_MORALE", companyLegalForm: "" },
        { entityType: "PERSONNE_MORALE", siret: null },
        { entityType: "PERSONNE_MORALE", siret: "" },
        { entityType: "PERSONNE_MORALE", companyAddress: null },
        { entityType: "PERSONNE_MORALE", companyAddress: "" },
        { entityType: "PERSONNE_MORALE", legalRepName: null },
        { entityType: "PERSONNE_MORALE", legalRepName: "" },
        { entityType: "PERSONNE_PHYSIQUE", firstName: null },
        { entityType: "PERSONNE_PHYSIQUE", firstName: "" },
        { entityType: "PERSONNE_PHYSIQUE", lastName: null },
        { entityType: "PERSONNE_PHYSIQUE", lastName: "" },
        { entityType: "PERSONNE_PHYSIQUE", personalAddress: null },
        { entityType: "PERSONNE_PHYSIQUE", personalAddress: "" },
      ],
    });
  }

  return { societyId, deletedAt: null, AND: andClauses };
}

export function buildTenantListOrderBy(
  query: Pick<TenantListQuery, "sort" | "order">,
): Prisma.TenantOrderByWithRelationInput[] {
  const { order } = query;
  switch (query.sort) {
    case "risque":
      // Énumération VERT < ORANGE < ROUGE : « desc » met les risques en tête.
      return [{ riskIndicator: order }, { companyName: "asc" }, { lastName: "asc" }, { id: "asc" }];
    case "connexion":
      return [{ portalAccess: { lastLoginAt: { sort: order, nulls: "last" } } }, { id: "asc" }];
    case "creation":
      return [{ createdAt: order }, { id: order }];
    case "nom":
    default:
      return [
        { companyName: { sort: order, nulls: "last" } },
        { lastName: { sort: order, nulls: "last" } },
        { firstName: { sort: order, nulls: "last" } },
        { id: order },
      ];
  }
}

export const TENANT_SORT_OPTIONS = [
  { sort: "nom", order: "asc", label: "Nom (A → Z)" },
  { sort: "nom", order: "desc", label: "Nom (Z → A)" },
  { sort: "risque", order: "desc", label: "Risque (élevé d'abord)" },
  { sort: "connexion", order: "desc", label: "Dernière connexion au portail" },
  { sort: "creation", order: "desc", label: "Création (récents d'abord)" },
] as const;
