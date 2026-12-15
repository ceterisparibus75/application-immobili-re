// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildBuildingListOrderBy,
  buildBuildingListWhere,
  computeBuildingsKpis,
  parseBuildingListQuery,
} from "./building-list";
import { buildLotListOrderBy, buildLotListWhere, parseLotListQuery } from "./lot-list";

const SOCIETY = "soc_1";

describe("immeubles", () => {
  it("paramètres : type, ville, tri", () => {
    const q = parseBuildingListQuery({ type: "MIXTE", ville: "Lyon", tri: "ville" });
    expect(q.filters).toEqual({ type: "MIXTE", ville: "Lyon" });
    expect(q.sort).toBe("ville");
    expect(parseBuildingListQuery({ type: "RESIDENTIEL", tri: "acquisitionPrice" })).toMatchObject({ filters: {}, sort: "nom" });
  });

  it("société en tête, critères sous AND", () => {
    const where = buildBuildingListWhere(SOCIETY, parseBuildingListQuery({ q: "rue victor", type: "BUREAU", ville: "Lyon", societyId: "autre" }));
    expect(where.societyId).toBe(SOCIETY);
    expect(Object.keys(where).sort()).toEqual(["AND", "societyId"]);
    const and = where.AND as unknown[];
    expect(and[0]).toEqual({ buildingType: "BUREAU" });
    expect(and[1]).toEqual({ city: { equals: "Lyon", mode: "insensitive" } });
    expect(and).toHaveLength(4); // 2 filtres + 2 mots
    expect(JSON.stringify(and)).toContain("addressLine1");
    expect(JSON.stringify(and)).not.toContain("societyId");
  });

  it("refuse une société vide", () => {
    expect(() => buildBuildingListWhere("", parseBuildingListQuery({}))).toThrow();
  });

  it("tri stable", () => {
    expect(buildBuildingListOrderBy({ sort: "nom", order: "asc" })).toEqual([{ name: "asc" }, { id: "asc" }]);
    expect(buildBuildingListOrderBy({ sort: "creation", order: "desc" })).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
  });

  it("indicateurs sur l'ensemble filtré", () => {
    expect(
      computeBuildingsKpis([
        { occupiedLots: 3, totalLots: 4, annualRent: 12000, totalCost: 200000, venalValue: 250000 },
        { occupiedLots: 0, totalLots: 2, annualRent: 0, totalCost: 0, venalValue: null },
      ]),
    ).toEqual({
      buildingCount: 2,
      totalLots: 6,
      occupiedLots: 3,
      occupancyPct: 50,
      totalAnnualRent: 12000,
      totalCost: 200000,
      totalVenalValue: 250000,
    });
    expect(computeBuildingsKpis([]).occupancyPct).toBe(0);
  });
});

describe("lots", () => {
  it("paramètres : statut, type, immeuble", () => {
    expect(parseLotListQuery({ statut: "VACANT", type: "PARKING", immeuble: "b1" }).filters).toEqual({
      statut: "VACANT",
      type: "PARKING",
      immeuble: "b1",
    });
    expect(parseLotListQuery({ statut: "LIBRE", type: "GARAGE", immeuble: "a b" }).filters).toEqual({});
  });

  it("accès par l'immeuble de la société, toujours en tête ; immeuble filtré sous AND", () => {
    const where = buildLotListWhere(SOCIETY, parseLotListQuery({ immeuble: "b-autre-societe", q: "A12" }));
    expect(where.building).toEqual({ is: { societyId: SOCIETY } });
    expect(Object.keys(where).sort()).toEqual(["AND", "building"]);
    expect(where.AND).toEqual(expect.arrayContaining([{ buildingId: "b-autre-societe" }]));
    expect(JSON.stringify(where.AND)).not.toContain("societyId");
  });

  it("refuse une société vide", () => {
    expect(() => buildLotListWhere("", parseLotListQuery({}))).toThrow();
  });

  it("tri par défaut : immeuble puis numéro", () => {
    expect(buildLotListOrderBy({ sort: "immeuble", order: "asc" })).toEqual([
      { building: { name: "asc" } },
      { number: "asc" },
      { id: "asc" },
    ]);
    expect(buildLotListOrderBy({ sort: "surface", order: "desc" })).toEqual([{ area: "desc" }, { id: "desc" }]);
  });
});
