// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildTenantListOrderBy, buildTenantListWhere, parseTenantListQuery } from "./tenant-list";

const SOCIETY = "soc_1";
const NOW = new Date("2026-12-15T12:00:00.000Z");

describe("parseTenantListQuery", () => {
  it("nouveaux paramètres", () => {
    const q = parseTenantListQuery({ q: "martin", statut: "active", type: "PERSONNE_MORALE", portail: "pending", dossier: "critical", tri: "risque" });
    expect(q.q).toBe("martin");
    expect(q.filters).toEqual({ statut: "active", type: "PERSONNE_MORALE", portail: "pending", dossier: "critical" });
    expect(q.sort).toBe("risque");
    expect(q.order).toBe("desc");
  });

  it("anciennes adresses (search, pageSize, filter_*) toujours comprises", () => {
    const q = parseTenantListQuery({ search: "durand", pageSize: "50", filter_status: "inactive", filter_entityType: "PERSONNE_PHYSIQUE", filter_portal: "recent" });
    expect(q.q).toBe("durand");
    expect(q.pageSize).toBe(50);
    expect(q.filters).toEqual({ statut: "inactive", type: "PERSONNE_PHYSIQUE", portail: "recent" });
  });

  it("valeurs hors liste ignorées", () => {
    expect(parseTenantListQuery({ statut: "tous", portail: "x", tri: "email" })).toMatchObject({ filters: {}, sort: "nom" });
  });
});

describe("buildTenantListWhere", () => {
  it("société et fiches non supprimées en tête, critères sous AND", () => {
    const where = buildTenantListWhere(SOCIETY, parseTenantListQuery({ q: "x", statut: "active", societyId: "autre" }), NOW);
    expect(where.societyId).toBe(SOCIETY);
    expect(where.deletedAt).toBeNull();
    expect(Object.keys(where).sort()).toEqual(["AND", "deletedAt", "societyId"]);
    expect(JSON.stringify(where.AND)).not.toContain("societyId");
  });

  it("refuse une société vide", () => {
    expect(() => buildTenantListWhere("", parseTenantListQuery({}))).toThrow();
  });

  it("filtre portail « sans accès » rangé sous AND (ne remplace pas un OR de recherche)", () => {
    const where = buildTenantListWhere(SOCIETY, parseTenantListQuery({ q: "dupont", portail: "no_access" }), NOW);
    const and = where.AND as unknown[];
    expect(and).toHaveLength(2);
    expect(and[1]).toEqual({ OR: [{ portalAccess: { is: null } }, { portalAccess: { is: { isActive: false } } }] });
  });

  it("filtre portail inactif 30 jours calculé depuis la date du jour", () => {
    const where = buildTenantListWhere(SOCIETY, parseTenantListQuery({ portail: "inactive_30" }), NOW);
    expect(where.AND).toEqual([
      { portalAccess: { is: { isActive: true, lastLoginAt: { lt: new Date("2026-11-15T12:00:00.000Z") } } } },
    ]);
  });

  it("dossier critique : clauses de complétude", () => {
    const where = buildTenantListWhere(SOCIETY, parseTenantListQuery({ dossier: "critical" }), NOW);
    expect(JSON.stringify(where.AND)).toContain("a-renseigner");
  });
});

describe("buildTenantListOrderBy", () => {
  it("tris de la liste blanche, stables", () => {
    expect(buildTenantListOrderBy({ sort: "creation", order: "desc" })).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(buildTenantListOrderBy({ sort: "risque", order: "desc" })[0]).toEqual({ riskIndicator: "desc" });
    expect(buildTenantListOrderBy({ sort: "connexion", order: "desc" })[0]).toEqual({
      portalAccess: { lastLoginAt: { sort: "desc", nulls: "last" } },
    });
    expect(buildTenantListOrderBy({ sort: "nom", order: "asc" }).at(-1)).toEqual({ id: "asc" });
  });
});
