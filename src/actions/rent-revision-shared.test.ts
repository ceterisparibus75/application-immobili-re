import { describe, it, expect } from "vitest"
import {
  addMonthsClamped,
  checkRevisionIntegrity,
  resolveRevisionTarget,
  getApplicableIndexYear,
  getDueRevisionDate,
  getNextRevisionDate,
} from "./rent-revision-shared"

const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)

describe("addMonthsClamped", () => {
  it("reste en fin de mois", () => {
    expect(addMonthsClamped(d(2026, 1, 31), 1)).toEqual(d(2026, 2, 28))
    expect(addMonthsClamped(d(2024, 2, 29), 12)).toEqual(d(2025, 2, 28))
    expect(addMonthsClamped(d(2026, 5, 15), 12)).toEqual(d(2027, 5, 15))
  })
})

describe("getNextRevisionDate — calendrier anniversaire", () => {
  it("1re échéance = début + fréquence sans révision", () => {
    expect(getNextRevisionDate(d(2024, 10, 10), 12)).toEqual(d(2025, 10, 10))
  })

  it("une révision saisie hors date (reprise) couvre l'échéance la plus proche", () => {
    // SMAC : anniversaire 10/10, révision saisie le 09/04/2026 → couvre 10/10/2025
    expect(getNextRevisionDate(d(2024, 10, 10), 12, d(2026, 4, 9))).toEqual(d(2026, 10, 10))
    // ANDRITZ : anniversaire 01/02, révision saisie le 09/04/2026 → couvre 01/02/2026
    expect(getNextRevisionDate(d(2025, 2, 1), 12, d(2026, 4, 9))).toEqual(d(2027, 2, 1))
  })

  it("une révision à la date anniversaire couvre cette échéance", () => {
    expect(getNextRevisionDate(d(2023, 2, 14), 12, d(2026, 2, 14))).toEqual(d(2027, 2, 14))
  })

  it("une révision ancienne laisse les échéances suivantes dues", () => {
    expect(getNextRevisionDate(d(2016, 9, 1), 12, d(2021, 9, 1))).toEqual(d(2022, 9, 1))
  })

  it("DATE_PERSONNALISEE : l'ancre est la 1re échéance", () => {
    expect(getNextRevisionDate(d(2026, 3, 3), 12, null, null, "DATE_PERSONNALISEE", 7, 1)).toEqual(d(2026, 7, 1))
    expect(getNextRevisionDate(d(2026, 3, 3), 12, d(2026, 7, 1), null, "DATE_PERSONNALISEE", 7, 1)).toEqual(d(2027, 7, 1))
  })
})

describe("getDueRevisionDate", () => {
  it("null si la prochaine échéance est après l'horizon", () => {
    expect(getDueRevisionDate(d(2027, 2, 1), 12, d(2026, 12, 31))).toBeNull()
  })

  it("retient la dernière échéance manquée avant l'horizon", () => {
    expect(getDueRevisionDate(d(2022, 9, 1), 12, d(2026, 12, 31))).toEqual(d(2026, 9, 1))
    expect(getDueRevisionDate(d(2026, 12, 5), 12, d(2026, 12, 31))).toEqual(d(2026, 12, 5))
  })
})

describe("getApplicableIndexYear — dernier trimestre publié à l'échéance", () => {
  it("indices commerciaux (~80 j après le trimestre)", () => {
    expect(getApplicableIndexYear("ILC", 2, d(2026, 10, 10))).toBe(2026) // T2 2026 publié fin sept.
    expect(getApplicableIndexYear("ILAT", 4, d(2026, 6, 1))).toBe(2025)  // T4 2025
    expect(getApplicableIndexYear("ILC", 4, d(2025, 7, 1))).toBe(2024)   // pas T4 2025
    expect(getApplicableIndexYear("ILC", 3, d(2026, 12, 23))).toBe(2026)
    expect(getApplicableIndexYear("ILC", 3, d(2026, 12, 1))).toBe(2025)
  })

  it("IRL (~20 j après le trimestre)", () => {
    expect(getApplicableIndexYear("IRL", 3, d(2026, 1, 19))).toBe(2025)
    expect(getApplicableIndexYear("IRL", 2, d(2026, 12, 5))).toBe(2026)
    expect(getApplicableIndexYear("IRL", 4, d(2026, 1, 10))).toBe(2024)
  })
})

describe("checkRevisionIntegrity", () => {
  const indices = [
    { quarter: 3, year: 2024, value: 137.71 },
    { quarter: 3, year: 2025, value: 137.09 },
  ];
  const base = {
    indexType: "ILC",
    revisionFrequency: 12,
    indices,
  };

  it("bail cohérent : aucune anomalie", () => {
    expect(
      checkRevisionIntegrity({
        ...base,
        currentRentHT: 2904.42,
        baseIndexValue: 137.09,
        baseIndexQuarter: "T3 2025",
        revisions: [
          { effectiveDate: new Date(2026, 0, 10), previousRentHT: 2917.56, newRentHT: 2904.42, newIndexValue: 137.09, formula: "2917.56 × (137.09 [T3 2025] / 137.71) = 2904.42" },
        ],
      }),
    ).toEqual([]);
  });

  it("détecte le cas ISA : indice T3 2025 utilisé en janvier 2025 et loyer divergent", () => {
    const codes = checkRevisionIntegrity({
      ...base,
      currentRentHT: 2891.34,
      baseIndexValue: 137.09,
      baseIndexQuarter: "T3 2025",
      revisions: [
        { effectiveDate: new Date(2025, 0, 10), previousRentHT: 2904.42, newRentHT: 2904.42, newIndexValue: 137.09, formula: "2904.42 × (137.09 [T3 2025] / 137.71) = 2891.34" },
      ],
    }).map((i) => i.code);
    expect(codes).toContain("RENT_MISMATCH");
    expect(codes).toContain("INDEX_NOT_PUBLISHED");
  });

  it("détecte doublon, chaîne cassée et indice de base faux", () => {
    const codes = checkRevisionIntegrity({
      ...base,
      currentRentHT: 100,
      baseIndexValue: 140,
      baseIndexQuarter: "T3 2025",
      revisions: [
        { effectiveDate: new Date(2026, 3, 11), previousRentHT: 110, newRentHT: 105, newIndexValue: 140, formula: null },
        { effectiveDate: new Date(2026, 3, 12), previousRentHT: 104, newRentHT: 100, newIndexValue: 140, formula: null },
      ],
    }).map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["BASE_INDEX_MISMATCH", "CHAIN_BROKEN", "DUPLICATE_REVISION"]));
  });

  it("signale l'absence d'indice de référence, ignore le taux fixe", () => {
    expect(
      checkRevisionIntegrity({ ...base, currentRentHT: 1, baseIndexValue: null, baseIndexQuarter: null, revisions: [] })[0].code,
    ).toBe("BASE_INDEX_MISSING");
    expect(
      checkRevisionIntegrity({ ...base, indexType: "POURCENTAGE_FIXE", currentRentHT: 1, baseIndexValue: null, baseIndexQuarter: null, revisions: [] }),
    ).toEqual([]);
  });
});

describe("resolveRevisionTarget", () => {
  it("bail en retard : dernière échéance due et indice publié à cette date", () => {
    const t = resolveRevisionTarget({
      leaseType: "COMMERCIAL_369",
      indexType: "ILC",
      baseIndexQuarter: "T2 2025",
      nextRevisionDate: new Date(2025, 11, 23),
      revisionFrequency: 12,
      now: new Date(2026, 11, 1),
    });
    expect(t.targetDate).toEqual(new Date(2025, 11, 23));
    expect(t.reference).toBeNull(); // T2 2025 déjà appliqué

    const t2 = resolveRevisionTarget({
      leaseType: "COMMERCIAL_369",
      indexType: "ILC",
      baseIndexQuarter: "T2 2025",
      nextRevisionDate: new Date(2026, 11, 23),
      revisionFrequency: 12,
      now: new Date(2026, 11, 1),
    });
    expect(t2.reference).toEqual({ quarter: 2, year: 2026 });
  });

  it("habitation en retard : effet à la date du jour", () => {
    const t = resolveRevisionTarget({
      leaseType: "HABITATION",
      indexType: "IRL",
      baseIndexQuarter: "T2 2024",
      nextRevisionDate: new Date(2025, 5, 1),
      revisionFrequency: 12,
      now: new Date(2026, 11, 1, 10),
    });
    expect(t.targetDate).toEqual(new Date(2026, 5, 1));
    expect(t.effectiveDate).toEqual(new Date(2026, 11, 1));
    expect(t.reference).toEqual({ quarter: 2, year: 2025 }); // T2 2026 pas encore publié au 01/06/2026
  });
});
