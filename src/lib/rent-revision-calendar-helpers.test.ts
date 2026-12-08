import { describe, it, expect } from "vitest"
import { addMonthsClamped, getApplicableIndexYear } from "./rent-revision-proposal"

// Tests repris de l'ancien rent-revision-shared.test.ts (helpers de calendrier
// désormais exposés directement par le service de proposition).

const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)

describe("addMonthsClamped", () => {
  it("reste en fin de mois", () => {
    expect(addMonthsClamped(d(2026, 1, 31), 1)).toEqual(d(2026, 2, 28))
    expect(addMonthsClamped(d(2024, 2, 29), 12)).toEqual(d(2025, 2, 28))
    expect(addMonthsClamped(d(2026, 5, 15), 12)).toEqual(d(2027, 5, 15))
  })
})

describe("getApplicableIndexYear — dernier trimestre publié à l'échéance", () => {
  it("indices commerciaux (~80 j après le trimestre)", () => {
    expect(getApplicableIndexYear("ILC", 2, d(2026, 10, 10))).toBe(2026) // T2 2026 publié fin sept.
    expect(getApplicableIndexYear("ILAT", 4, d(2026, 6, 1))).toBe(2025) // T4 2025
    expect(getApplicableIndexYear("ILC", 4, d(2025, 7, 1))).toBe(2024) // pas T4 2025
    expect(getApplicableIndexYear("ILC", 3, d(2026, 12, 23))).toBe(2026)
    expect(getApplicableIndexYear("ILC", 3, d(2026, 12, 1))).toBe(2025)
  })

  it("IRL (~20 j après le trimestre)", () => {
    expect(getApplicableIndexYear("IRL", 3, d(2026, 1, 19))).toBe(2025)
    expect(getApplicableIndexYear("IRL", 2, d(2026, 12, 5))).toBe(2026)
    expect(getApplicableIndexYear("IRL", 4, d(2026, 1, 10))).toBe(2024)
  })
})
