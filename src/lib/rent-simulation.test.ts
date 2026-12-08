import { describe, expect, it } from "vitest";
import {
  averageAnnualIndexVariation,
  clampSimulationYears,
  computeSmoothingPath,
  simulateRentIndexation,
  type RentSimulationInput,
} from "./rent-simulation";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

function input(overrides: Partial<RentSimulationInput> = {}): RentSimulationInput {
  return {
    regime: "ECHELLE_MOBILE",
    indexType: "ILC",
    startRentHT: 1000,
    lastFixationRentHT: 1000,
    firstRevisionDate: d(2027, 1, 1),
    frequencyMonths: 12,
    baseQuarter: 2,
    tenantIsSme: false,
    territory: "METROPOLE",
    annualVariationPct: 3,
    years: 3,
    now: d(2026, 12, 8),
    ...overrides,
  };
}

describe("clampSimulationYears", () => {
  it("borne entre 1 et 9", () => {
    expect(clampSimulationYears(0)).toBe(1);
    expect(clampSimulationYears(12)).toBe(9);
    expect(clampSimulationYears(4.4)).toBe(4);
    expect(clampSimulationYears(Number.NaN)).toBe(3);
  });
});

describe("averageAnnualIndexVariation", () => {
  const ilc = [
    { quarter: 2, year: 2022, value: 100 },
    { quarter: 2, year: 2023, value: 104 },
    { quarter: 2, year: 2024, value: 106.08 },
    { quarter: 2, year: 2025, value: 107.1408 },
    { quarter: 3, year: 2025, value: 999 },
  ];
  it("moyenne des 3 dernières variations au trimestre du bail", () => {
    // 4 %, 2 %, 1 % → 2,33 %
    expect(averageAnnualIndexVariation(ilc, 2)).toBe(2.33);
  });
  it("historique incomplet : moyenne sur ce qui existe", () => {
    expect(averageAnnualIndexVariation(ilc.slice(2, 4), 2)).toBe(1);
  });
  it("aucun historique", () => {
    expect(averageAnnualIndexVariation([], 2)).toBeNull();
    expect(averageAnnualIndexVariation([{ quarter: 2, year: 2025, value: 100 }], 2)).toBeNull();
  });
});

describe("simulateRentIndexation", () => {
  it("projection annuelle composée sur N années", () => {
    const r = simulateRentIndexation(input());
    expect(r.steps.map((s) => s.rentAfter)).toEqual([1030, 1060.9, 1092.73]);
    expect(r.finalRentHT).toBe(1092.73);
    expect(r.totalVariationPct).toBe(9.27);
    expect(r.l145_39).toBeNull();
  });

  it("révision triennale : une échéance tous les 3 ans, variation cumulée sur la période", () => {
    const r = simulateRentIndexation(
      input({ regime: "REVISION_TRIENNALE", frequencyMonths: 36, years: 6, annualVariationPct: 2 }),
    );
    expect(r.steps).toHaveLength(2);
    expect(r.steps[0].rentAfter).toBe(1061.21);
  });

  it("alerte L145-39 au franchissement de +25 % depuis la dernière fixation", () => {
    const r = simulateRentIndexation(input({ annualVariationPct: 6, years: 5, lastFixationRentHT: 1000 }));
    // 1060, 1123.6, 1191.02, 1262.48 → franchi à la 4e échéance
    expect(r.l145_39?.date).toEqual(d(2030, 1, 1));
    expect(r.l145_39?.thresholdRentHT).toBe(1250);
    expect(r.steps.filter((s) => s.crossesL145_39)).toHaveLength(1);
  });

  it("pas d'alerte L145-39 hors échelle mobile", () => {
    const r = simulateRentIndexation(input({ regime: "LOI_1989", indexType: "IRL", annualVariationPct: 10, years: 5 }));
    expect(r.l145_39).toBeNull();
  });

  it("plafond légal ILC PME appliqué (bouclier 2022-2024)", () => {
    const r = simulateRentIndexation(
      input({
        tenantIsSme: true,
        annualVariationPct: 6,
        firstRevisionDate: d(2023, 1, 1),
        now: d(2022, 12, 1),
        years: 1,
      }),
    );
    expect(r.steps[0].legalCap?.pct).toBe(3.5);
    expect(r.steps[0].rentAfter).toBe(1035);
  });

  it("loyer gelé (DPE F/G) : aucune hausse", () => {
    const r = simulateRentIndexation(input({ frozen: true }));
    expect(r.finalRentHT).toBe(1000);
  });

  it("échéances passées : la projection démarre à la prochaine échéance future", () => {
    const r = simulateRentIndexation(input({ firstRevisionDate: d(2025, 1, 1), years: 1 }));
    expect(r.steps[0].date).toEqual(d(2027, 1, 1));
  });

  it("lissage 10 %/an informatif pour un bail commercial déplafonné", () => {
    const r = simulateRentIndexation(input({ uncappedTargetRentHT: 1300 }));
    expect(r.smoothing).toEqual([
      { year: 1, rentHT: 1100 },
      { year: 2, rentHT: 1210 },
      { year: 3, rentHT: 1300 },
    ]);
    expect(simulateRentIndexation(input({ regime: "LOI_1989", uncappedTargetRentHT: 1300 })).smoothing).toBeNull();
  });
});

describe("computeSmoothingPath", () => {
  it("s'arrête à la valeur cible", () => {
    expect(computeSmoothingPath(1000, 1050)).toEqual([{ year: 1, rentHT: 1050 }]);
    expect(computeSmoothingPath(1000, 900)).toEqual([]);
  });
});
