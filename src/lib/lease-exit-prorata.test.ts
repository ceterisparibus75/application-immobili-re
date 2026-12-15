import { describe, it, expect } from "vitest"
import { daysInclusive, getBillingPeriodContaining, toUtcDay } from "./lease-exit-prorata"

const d = (s: string) => new Date(`${s}T00:00:00.000Z`)

describe("getBillingPeriodContaining", () => {
  it("mois, trimestre civil, semestre, année", () => {
    expect(getBillingPeriodContaining(d("2026-02-14"), "MENSUEL")).toEqual({ periodStart: d("2026-02-01"), periodEnd: d("2026-02-28") })
    expect(getBillingPeriodContaining(d("2026-05-10"), "TRIMESTRIEL")).toEqual({ periodStart: d("2026-04-01"), periodEnd: d("2026-06-30") })
    expect(getBillingPeriodContaining(d("2026-08-10"), "SEMESTRIEL")).toEqual({ periodStart: d("2026-07-01"), periodEnd: d("2026-12-31") })
    expect(getBillingPeriodContaining(d("2026-08-10"), "ANNUEL")).toEqual({ periodStart: d("2026-01-01"), periodEnd: d("2026-12-31") })
  })
  it("année calée sur l'échéance contractuelle (1er juillet)", () => {
    expect(getBillingPeriodContaining(d("2026-03-10"), "ANNUEL", { month: 7, day: 1 })).toEqual({ periodStart: d("2025-07-01"), periodEnd: d("2026-06-30") })
    expect(getBillingPeriodContaining(d("2026-07-01"), "ANNUEL", { month: 7, day: 1 })).toEqual({ periodStart: d("2026-07-01"), periodEnd: d("2027-06-30") })
  })
})

describe("daysInclusive / toUtcDay", () => {
  it("compte le jour de sortie inclus", () => {
    expect(daysInclusive(d("2026-03-01"), d("2026-03-15"))).toBe(15)
    expect(toUtcDay(new Date("2026-03-15T18:30:00.000Z"))).toEqual(d("2026-03-15"))
  })
})

// Le montant de la dernière échéance est calculé par le moteur habituel :
// voir src/lib/lease-exit-invoice.test.ts (A74 à A76).
