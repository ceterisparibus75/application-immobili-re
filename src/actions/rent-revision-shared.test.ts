import { describe, it, expect } from "vitest"
import {
  addMonthsClamped,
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
