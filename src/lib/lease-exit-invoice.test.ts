import { describe, it, expect, vi } from "vitest"

vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({ storage: { from: vi.fn() } })) }))
vi.mock("@/lib/encryption", () => ({ encrypt: vi.fn((v: string) => v), decrypt: vi.fn((v: string) => v) }))
vi.mock("@/lib/env", () => ({ env: process.env }))

import { prismaMock } from "@/test/mocks/prisma"
import { computeExitInvoice, type ExitInvoiceLease } from "./lease-exit-invoice"
import { computeRentInvoiceDraft } from "@/actions/invoice-shared"
import { computeProratedPeriodRent } from "./rent-period"

const d = (s: string) => new Date(`${s}T00:00:00.000Z`)

/** Bail mensuel de 3 100 € HT, sans TVA ni provisions (scénarios de l'audit). */
function lease(overrides: Partial<ExitInvoiceLease> = {}): ExitInvoiceLease {
  return {
    id: "lease-1",
    tenantId: "tenant-1",
    startDate: d("2026-01-01"),
    entryDate: null,
    endDate: null,
    exitDate: null,
    status: "EN_COURS",
    currentRentHT: 3100,
    progressiveRent: null,
    rentFreeMonths: 0,
    rentSteps: [],
    rentRevisions: [],
    amendments: [],
    paymentFrequency: "MENSUEL",
    billingAnchorMonth: null,
    billingAnchorDay: null,
    vatApplicable: false,
    vatRate: 0,
    chargeProvisions: [],
    lot: { number: "3", building: { name: "Immeuble A" } },
    ...overrides,
  }
}

/** Moteur habituel : l'appel de loyer de janvier 2027 d'un bail sorti le 25/01. */
function habitualRent(l: ExitInvoiceLease): number {
  return computeProratedPeriodRent({
    periodStart: d("2027-01-01"),
    periodEnd: d("2027-01-31"),
    lease: { ...l, exitDate: d("2027-01-25") },
  }).rentHT
}

describe("computeExitInvoice — facture de sortie par le moteur habituel", () => {
  it("A74 : entrée le 16/01 et sortie le 25/01 → 10/31 j. de 3 100 € = 1 000 €", async () => {
    const l = lease({ startDate: d("2027-01-16"), entryDate: d("2027-01-16") })
    const exit = await computeExitInvoice(l, d("2027-01-25"))
    expect(exit.cyclePeriodStart).toEqual(d("2027-01-01"))
    expect(exit.periodEnd).toEqual(d("2027-01-31"))
    expect(exit.prorated.occupancy.occupiedDays).toBe(10)
    expect(exit.totalHT).toBe(1000)
    expect(exit.totalHT).toBe(habitualRent(l))
  })

  it("A75 : révision au 16/01 (3 100 € → 6 200 €), sortie le 25/01 → 1 500 € + 2 000 € = 3 500 €", async () => {
    const l = lease({
      currentRentHT: 6200,
      rentRevisions: [{ effectiveDate: d("2027-01-16"), previousRentHT: 3100, newRentHT: 6200 }],
    })
    const exit = await computeExitInvoice(l, d("2027-01-25"))
    expect(exit.lines.map((line) => line.totalHT)).toEqual([1500, 2000])
    expect(exit.totalHT).toBe(3500)
  })

  it("A75 : un avenant de loyer au 16/01 est ventilé de la même façon", async () => {
    const l = lease({
      currentRentHT: 6200,
      amendments: [{ effectiveDate: d("2027-01-16"), previousRentHT: 3100, newRentHT: 6200 }],
    })
    const exit = await computeExitInvoice(l, d("2027-01-25"))
    expect(exit.totalHT).toBe(3500)
    expect(exit.lines[1].label).toContain("avenant")
  })

  it("A76 : franchise d'un demi-mois, sortie le 25/01 → 9 j. payants = 900 €", async () => {
    const l = lease({ startDate: d("2027-01-01"), rentFreeMonths: 0.5 })
    const exit = await computeExitInvoice(l, d("2027-01-25"))
    expect(exit.prorated.paidDays).toBe(9)
    expect(exit.totalHT).toBe(900)
    expect(exit.totalHT).toBe(habitualRent(l))
  })

  it("proratise les provisions aux jours occupés et applique la TVA du bail", async () => {
    const l = lease({
      currentRentHT: 3100,
      vatApplicable: true,
      vatRate: 20,
      chargeProvisions: [{ label: "Provision sur charges", monthlyAmount: 310, vatRate: 20, startDate: d("2026-01-01"), endDate: null }],
    })
    const exit = await computeExitInvoice(l, d("2027-01-10"))
    expect(exit.rentHT).toBe(1000)
    expect(exit.chargesHT).toBe(100)
    expect(exit.totalHT).toBe(1100)
    expect(exit.totalVAT).toBe(220)
  })

  it("trimestriel : période civile qui contient la sortie", async () => {
    const l = lease({ paymentFrequency: "TRIMESTRIEL", currentRentHT: 9000 })
    const exit = await computeExitInvoice(l, d("2027-02-14"))
    expect(exit.cyclePeriodStart).toEqual(d("2027-01-01"))
    expect(exit.periodEnd).toEqual(d("2027-03-31"))
    // 45 j. sur 90
    expect(exit.totalHT).toBe(4500)
  })

  it("comparaison directe : même total que l'actualisation d'un brouillon par le moteur habituel", async () => {
    const scenarios: Array<Partial<ExitInvoiceLease>> = [
      { startDate: d("2027-01-16"), entryDate: d("2027-01-16") },
      { currentRentHT: 6200, rentRevisions: [{ effectiveDate: d("2027-01-16"), previousRentHT: 3100, newRentHT: 6200 }] },
      { startDate: d("2027-01-01"), rentFreeMonths: 0.5 },
      { chargeProvisions: [{ label: "Provision", monthlyAmount: 155, vatRate: 0, startDate: d("2026-01-01"), endDate: null }] },
    ]
    for (const overrides of scenarios) {
      const l = lease(overrides)
      const exit = await computeExitInvoice(l, d("2027-01-25"))
      prismaMock.lease.findFirst.mockResolvedValueOnce({
        ...l,
        exitDate: d("2027-01-25"),
        tenantId: "tenant-1",
        tenant: { defaultInvoiceNote: null },
        billingTerm: "A_ECHOIR",
        isThirdPartyManaged: false,
        managementFeeType: null,
        managementFeeValue: null,
        managementFeeBasis: null,
        managementFeeVatRate: null,
      } as never)
      const draft = await computeRentInvoiceDraft("society-1", "lease-1", new Date(2027, 0, 1))
      expect(Math.round(draft!.totalHT * 100) / 100).toBe(exit.totalHT)
    }
  })
})

describe("Facture de sortie avec TVA à 20 % et loyer de 100 € HT par jour", () => {
  it.each([
    { entry: "2027-02-01", exit: "2027-02-28", rent: 2800, days: 28 },
    { entry: "2028-02-01", exit: "2028-02-29", rent: 2900, days: 29 },
    { entry: "2028-02-29", exit: "2028-02-29", rent: 2900, days: 1 },
    { entry: "2028-02-15", exit: "2028-02-29", rent: 2900, days: 15 },
    { entry: "2027-04-16", exit: "2027-04-30", rent: 3000, days: 15 },
    { entry: "2027-12-30", exit: "2027-12-31", rent: 3100, days: 2 },
    { entry: "2027-12-30", exit: "2028-01-01", rent: 3100, days: 1 },
  ])("du $entry au $exit, facture $days jour(s) sur le dernier mois", async ({ entry, exit, rent, days }) => {
    const contract = lease({
      startDate: d(entry), entryDate: d(entry), currentRentHT: rent, vatApplicable: true, vatRate: 20,
    })
    const result = await computeExitInvoice(contract, d(exit))
    expect(result.prorated.occupancy.occupiedDays).toBe(days)
    expect(result).toMatchObject({ totalHT: days * 100, totalVAT: days * 20, totalTTC: days * 120 })
  })
})
