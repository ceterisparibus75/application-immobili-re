import { describe, expect, it } from "vitest";
import { buildingMarketValue, valuationScopeLabel } from "./building-market-value";

describe("valeur vénale et périmètre de la valorisation (A348)", () => {
  it("valeur retenue : évaluation IA, puis valeur de marché, puis prix d'acquisition", () => {
    expect(buildingMarketValue({ aiValue: 3, marketValue: 2, acquisitionPrice: 1 })).toBe(3);
    expect(buildingMarketValue({ marketValue: null, acquisitionPrice: 1 })).toBe(1);
    expect(buildingMarketValue({})).toBeNull();
  });

  it("libellé du périmètre : seulement si la valorisation est incomplète", () => {
    expect(valuationScopeLabel({ valuedBuildings: 1, totalBuildings: 2 })).toBe("sur 1 immeuble sur 2");
    expect(valuationScopeLabel({ valuedBuildings: 2, totalBuildings: 3 })).toBe("sur 2 immeubles sur 3");
    expect(valuationScopeLabel({ valuedBuildings: 2, totalBuildings: 2 })).toBeNull();
    expect(valuationScopeLabel({ valuedBuildings: 0, totalBuildings: 0 })).toBeNull();
    expect(valuationScopeLabel(undefined)).toBeNull();
  });
});
