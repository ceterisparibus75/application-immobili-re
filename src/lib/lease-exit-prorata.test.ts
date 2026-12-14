import { describe, it, expect } from "vitest"
import { buildExitInvoiceLines, daysInclusive, getBillingPeriodContaining, prorateUntilExit } from "./lease-exit-prorata"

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

describe("prorateUntilExit", () => {
  it("compte le jour de sortie inclus", () => {
    expect(daysInclusive(d("2026-03-01"), d("2026-03-15"))).toBe(15)
    expect(prorateUntilExit({ periodStart: d("2026-03-01"), periodEnd: d("2026-03-31"), exitDate: d("2026-03-15"), periodAmount: 620 })).toEqual({ occupiedDays: 15, totalDays: 31, amount: 300 })
  })
  it("borne à 0 et à la période complète", () => {
    expect(prorateUntilExit({ periodStart: d("2026-03-01"), periodEnd: d("2026-03-31"), exitDate: d("2026-02-20"), periodAmount: 620 }).amount).toBe(0)
    expect(prorateUntilExit({ periodStart: d("2026-03-01"), periodEnd: d("2026-03-31"), exitDate: d("2026-04-02"), periodAmount: 620 }).amount).toBe(620)
  })
})

describe("buildExitInvoiceLines", () => {
  it("proratise loyer et provisions avec TVA", () => {
    const r = buildExitInvoiceLines({
      exitDate: d("2026-04-15"),
      frequency: "MENSUEL",
      periodRentHT: 1500,
      rentVatRate: 20,
      monthlyCharges: [{ label: "Provision sur charges", monthlyAmount: 300, vatRate: 20 }],
      lotLabel: "Imm. A – Lot 1",
    })
    expect(r.occupiedDays).toBe(15)
    expect(r.totalDays).toBe(30)
    expect(r.lines).toHaveLength(2)
    expect(r.lines[0].totalHT).toBe(750)
    expect(r.lines[0].label).toContain("prorata 15/30 j.")
    expect(r.lines[1].totalHT).toBe(150)
    expect(r.totalHT).toBe(900)
    expect(r.totalVAT).toBe(180)
    expect(r.totalTTC).toBe(1080)
  })
  it("multiplie les provisions mensuelles sur un trimestre", () => {
    const r = buildExitInvoiceLines({
      exitDate: d("2026-03-31"),
      frequency: "TRIMESTRIEL",
      periodRentHT: 3000,
      rentVatRate: 0,
      monthlyCharges: [{ label: "Charges", monthlyAmount: 100, vatRate: 0 }],
      lotLabel: "Lot",
    })
    expect(r.totalHT).toBe(3300)
  })
  it("ignore les lignes nulles", () => {
    const r = buildExitInvoiceLines({ exitDate: d("2026-03-31"), frequency: "MENSUEL", periodRentHT: 0, rentVatRate: 0, monthlyCharges: [], lotLabel: "" })
    expect(r.lines).toEqual([])
  })
})
