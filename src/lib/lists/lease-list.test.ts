// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildLeaseListOrderBy, buildLeaseListWhere, parseLeaseListQuery } from "./lease-list";

const SOCIETY = "soc_1";

describe("parseLeaseListQuery", () => {
  it("filtres statut / type / immeuble validés", () => {
    expect(parseLeaseListQuery({ statut: "RESILIE", type: "COMMERCIAL_369", immeuble: "b1" }).filters).toEqual({
      statut: "RESILIE",
      type: "COMMERCIAL_369",
      immeuble: "b1",
    });
    expect(parseLeaseListQuery({ statut: "TERMINE", type: "BAIL", immeuble: "../x" }).filters).toEqual({});
  });

  it("tri par défaut : statut puis immeuble ; loyer décroissant par défaut", () => {
    expect(parseLeaseListQuery({}).sort).toBe("defaut");
    expect(parseLeaseListQuery({ tri: "loyer" }).order).toBe("desc");
    expect(parseLeaseListQuery({ tri: "deletedAt" }).sort).toBe("defaut");
  });
});

describe("buildLeaseListWhere", () => {
  it("société et baux non supprimés toujours présents, critères sous AND", () => {
    const where = buildLeaseListWhere(SOCIETY, parseLeaseListQuery({ q: "dupont", statut: "EN_COURS", societyId: "autre", deletedAt: "x" }));
    expect(where.societyId).toBe(SOCIETY);
    expect(where.deletedAt).toBeNull();
    expect(Object.keys(where).sort()).toEqual(["AND", "deletedAt", "societyId"]);
    expect(JSON.stringify(where.AND)).not.toContain("societyId");
  });

  it("refuse une société vide", () => {
    expect(() => buildLeaseListWhere("", parseLeaseListQuery({}))).toThrow();
  });

  it("sans critère : AND vide", () => {
    expect(buildLeaseListWhere(SOCIETY, parseLeaseListQuery({})).AND).toEqual([]);
  });

  it("statut, type et immeuble (lot principal ou lot secondaire)", () => {
    const where = buildLeaseListWhere(SOCIETY, parseLeaseListQuery({ statut: "RESILIE", type: "MEUBLE", immeuble: "b1" }));
    expect(where.AND).toEqual([
      { status: "RESILIE" },
      { leaseType: "MEUBLE" },
      {
        OR: [
          { lot: { is: { buildingId: "b1" } } },
          { leaseLots: { some: { lot: { is: { buildingId: "b1" } } } } },
        ],
      },
    ]);
  });

  it("recherche : locataire, lot (principal et secondaires), immeuble, ville, n° de bail", () => {
    const where = buildLeaseListWhere(SOCIETY, parseLeaseListQuery({ q: "A12" }));
    const text = JSON.stringify(where.AND);
    for (const field of ["leaseNumber", "lastName", "companyName", '"number"', "leaseLots", '"name"', '"city"']) {
      expect(text).toContain(field);
    }
  });
});

describe("buildLeaseListOrderBy", () => {
  it("tri stable par identifiant", () => {
    expect(buildLeaseListOrderBy({ sort: "loyer", order: "desc" })).toEqual([{ currentRentHT: "desc" }, { id: "desc" }]);
    expect(buildLeaseListOrderBy({ sort: "fin", order: "asc" })).toEqual([{ endDate: "asc" }, { id: "asc" }]);
    expect(buildLeaseListOrderBy({ sort: "defaut", order: "asc" })[0]).toEqual({ status: "asc" });
    expect(buildLeaseListOrderBy({ sort: "defaut", order: "asc" }).at(-1)).toEqual({ id: "asc" });
  });
});
