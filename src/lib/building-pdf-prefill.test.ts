import { describe, expect, it } from "vitest";
import { buildingPrefillFromAnalysis, parseAiDate, parseAiNumber } from "./building-pdf-prefill";

const TYPES = ["HABITATION", "MAISON", "BUREAU", "COMMERCE", "MIXTE", "ENTREPOT"];
const NOW = new Date("2026-12-15T12:00:00Z");

describe("parseAiNumber", () => {
  it("accepte un nombre ou un texte au format français", () => {
    expect(parseAiNumber(250000)).toBe(250000);
    expect(parseAiNumber("350 000,00 €")).toBe(350000);
    expect(parseAiNumber("1 250,50 m²")).toBe(1250.5);
    expect(parseAiNumber("420000 euros")).toBe(420000);
  });

  it("renvoie null pour une valeur illisible ou absente", () => {
    expect(parseAiNumber("environ 300 k€")).toBeNull();
    expect(parseAiNumber(null)).toBeNull();
    expect(parseAiNumber(undefined)).toBeNull();
    expect(parseAiNumber(Number.NaN)).toBeNull();
  });
});

describe("parseAiDate", () => {
  it("garde une date AAAA-MM-JJ et convertit JJ/MM/AAAA", () => {
    expect(parseAiDate("2021-06-30")).toBe("2021-06-30");
    expect(parseAiDate("30/06/2021")).toBe("2021-06-30");
    expect(parseAiDate("1/2/2020")).toBe("2020-02-01");
  });

  it("écarte une date impossible ou illisible", () => {
    expect(parseAiDate("2021-02-30")).toBeUndefined();
    expect(parseAiDate("juin 2021")).toBeUndefined();
    expect(parseAiDate(null)).toBeUndefined();
  });
});

describe("buildingPrefillFromAnalysis", () => {
  it("reprend le prix d'acquisition (et la valeur comptable nette) en saisie lisible", () => {
    const prefill = buildingPrefillFromAnalysis(
      { name: "Immeuble A", acquisitionPrice: 1250000.5, totalArea: 812.5, yearBuilt: 1975, buildingType: "BUREAU", postalCode: "75002" },
      TYPES,
      NOW,
    );
    expect(prefill).toEqual({
      name: "Immeuble A",
      acquisitionPrice: "1250000,5",
      netBookValue: "1250000,5",
      totalArea: "812,5",
      yearBuilt: "1975",
      buildingType: "BUREAU",
      postalCode: "75002",
    });
  });

  it("laisse vides les valeurs illisibles ou hors bornes au lieu de bloquer l'envoi", () => {
    const prefill = buildingPrefillFromAnalysis(
      { yearBuilt: 2030, totalArea: 0, acquisitionPrice: "inconnu", buildingType: "CHATEAU", postalCode: "7500", addressLine2: null, city: "  " },
      TYPES,
      NOW,
    );
    expect(prefill).toEqual({});
  });
});
