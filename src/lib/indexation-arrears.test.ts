import { describe, it, expect } from "vitest"
import {
  computeIndexationArrears,
  type ArrearsInvoiceInput,
  type ArrearsLeaseInput,
} from "./indexation-arrears"

const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)
const NOW = d(2026, 12, 8)

const ILC = [
  { quarter: 1, year: 2021, value: 102 },
  { quarter: 1, year: 2022, value: 105 },
  { quarter: 1, year: 2023, value: 110 },
  { quarter: 1, year: 2024, value: 113 },
  { quarter: 1, year: 2025, value: 114 },
  { quarter: 1, year: 2026, value: 115 },
]

function lease(overrides: Partial<ArrearsLeaseInput> = {}): ArrearsLeaseInput {
  return {
    id: "lease-1",
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    indexationRegime: "ECHELLE_MOBILE",
    indexType: "ILC",
    baseIndexValue: 100,
    baseIndexQuarter: "T1 2020",
    initialIndexValue: 100,
    initialIndexQuarter: "T1 2020",
    currentRentHT: 1000,
    baseRentHT: 1000,
    startDate: d(2020, 7, 1),
    revisionFrequency: 12,
    revisionDateBasis: "DATE_SIGNATURE",
    paymentFrequency: "MENSUEL",
    ...overrides,
  }
}

let seq = 0
function invoice(
  start: Date,
  end: Date,
  rentHT: number,
  overrides: Partial<ArrearsInvoiceInput> = {},
): ArrearsInvoiceInput {
  seq++
  return {
    id: `inv-${seq}`,
    invoiceNumber: `F-${seq}`,
    invoiceType: "APPEL_LOYER",
    status: "PAYE",
    periodStart: start,
    periodEnd: end,
    lines: [
      { label: "Loyer Immeuble – Lot 1 — période", totalHT: rentHT },
      { label: "Provision sur charges — période", totalHT: 100 },
    ],
    ...overrides,
  }
}

/** Appels mensuels du mois (fromY, fromM) au mois (toY, toM) inclus, au loyer fixe `rentHT`. */
function monthly(fromY: number, fromM: number, toY: number, toM: number, rentHT: number | ((y: number, m: number) => number)) {
  const out: ArrearsInvoiceInput[] = []
  for (let y = fromY, m = fromM; y < toY || (y === toY && m <= toM); m === 12 ? ((m = 1), y++) : m++) {
    out.push(invoice(d(y, m, 1), d(y, m + 1, 0), typeof rentHT === "number" ? rentHT : rentHT(y, m)))
  }
  return out
}

describe("rappels d'indexation — périmètre", () => {
  it("loi 1989 et révision triennale : non applicable", () => {
    const hab = computeIndexationArrears(lease({ leaseType: "HABITATION", indexationRegime: null, indexType: "IRL" }), [], [], [], NOW)
    expect(hab.applicable).toBe(false)
    expect(hab.reason).toContain("loi 1989")
    const tri = computeIndexationArrears(lease({ indexationRegime: "REVISION_TRIENNALE" }), [], [], ILC, NOW)
    expect(tri.applicable).toBe(false)
  })

  it("indice initial manquant : non calculable", () => {
    const r = computeIndexationArrears(
      lease({ initialIndexValue: null, initialIndexQuarter: null, baseIndexValue: null }),
      [],
      [],
      ILC,
      NOW,
    )
    expect(r.applicable).toBe(false)
    expect(r.reason).toContain("Indice initial")
  })
})

describe("rappels d'indexation — chiffrage", () => {
  it("indexation jamais appliquée : écart par période, prescription de 5 ans", () => {
    const invoices = monthly(2021, 1, 2026, 12, 1000)
    const r = computeIndexationArrears(lease(), invoices, [], ILC, NOW)
    expect(r.applicable).toBe(true)
    // Prescription : périodes débutant à partir du 08/12/2021 → janvier 2022 ; décembre 2026 débute avant aujourd'hui.
    expect(r.periods[0].periodStart).toEqual(d(2022, 1, 1))
    expect(r.periods).toHaveLength(60)
    expect(r.periods[0]).toMatchObject({ theoreticalRentHT: 1020, billedRentHT: 1000, differenceHT: 20, status: "UNDER_BILLED" })
    expect(r.periods[0].note).toBe("Indexation non appliquée au bail")
    const july2024 = r.periods.find((p) => p.periodStart.getTime() === d(2024, 7, 1).getTime())
    expect(july2024?.theoreticalRentHT).toBe(1130)
    // 6×20 + 12×50 + 12×100 + 12×130 + 12×140 + 6×150
    expect(r.totalUnderBilledHT).toBe(6060)
    expect(r.underBilledCount).toBe(60)
    expect(r.totalOverBilledHT).toBe(0)
    expect(r.theoreticalSteps.map((s) => s.rentHT)).toEqual([1000, 1020, 1050, 1100, 1130, 1140, 1150])
  })

  it("loyer correctement indexé : aucune période sous-facturée", () => {
    const rentFor = (y: number, m: number) => {
      const year = m >= 7 ? y : y - 1
      return ({ 2021: 1020, 2022: 1050, 2023: 1100, 2024: 1130, 2025: 1140, 2026: 1150 } as Record<number, number>)[year] ?? 1020
    }
    const invoices = monthly(2022, 1, 2026, 12, rentFor)
    const r = computeIndexationArrears(lease(), invoices, [], ILC, NOW)
    expect(r.periods.every((p) => p.status === "OK")).toBe(true)
    expect(r.totalUnderBilledHT).toBe(0)
  })

  it("sur-facturation signalée à part, sans compensation", () => {
    const r = computeIndexationArrears(
      lease(),
      [invoice(d(2026, 8, 1), d(2026, 8, 31), 1200), invoice(d(2026, 9, 1), d(2026, 9, 30), 1100)],
      [],
      ILC,
      NOW,
    )
    expect(r.periods.map((p) => p.status)).toEqual(["OVER_BILLED", "UNDER_BILLED"])
    expect(r.totalOverBilledHT).toBe(50)
    expect(r.totalUnderBilledHT).toBe(50)
  })

  it("prorata : révision au 15 du mois dans une période mensuelle", () => {
    const r = computeIndexationArrears(
      lease({ startDate: d(2020, 7, 15) }),
      [invoice(d(2025, 7, 1), d(2025, 7, 31), 1130)],
      [],
      ILC,
      NOW,
    )
    // 14 j à 1130 + 17 j à 1140, sur 31 j.
    expect(r.periods[0].theoreticalRentHT).toBe(1135.48)
    expect(r.periods[0].differenceHT).toBe(5.48)
  })

  it("périodes partielles : entrée et sortie en cours de mois (taux fixe contractuel)", () => {
    const fixed = lease({
      indexationRegime: "CONTRACTUEL",
      indexType: "POURCENTAGE_FIXE",
      baseIndexValue: null,
      baseIndexQuarter: null,
      initialIndexValue: null,
      initialIndexQuarter: null,
      fixedAnnualIndexationRate: 2,
      startDate: d(2025, 3, 15),
      exitDate: d(2026, 4, 20),
    })
    const invoices = [
      invoice(d(2025, 3, 1), d(2025, 3, 31), 548.39), // 17/31 j. facturés à l'entrée
      invoice(d(2026, 3, 1), d(2026, 3, 31), 1000), // révision au 15/03/2026 non appliquée
      invoice(d(2026, 4, 1), d(2026, 4, 30), 666.67), // sortie le 20/04 : 20/30 j.
    ]
    const r = computeIndexationArrears(fixed, invoices, [], [], NOW)
    expect(r.periods[0]).toMatchObject({ theoreticalRentHT: 548.39, status: "OK" })
    // 14 j à 1000 + 17 j à 1020 sur 31 j.
    expect(r.periods[1]).toMatchObject({ theoreticalRentHT: 1010.97, differenceHT: 10.97 })
    // 20 j à 1020 sur 30 j.
    expect(r.periods[2]).toMatchObject({ theoreticalRentHT: 680, differenceHT: 13.33 })
  })

  it("loyer trimestriel : échéance nominale de 3 mois", () => {
    const r = computeIndexationArrears(
      lease({ paymentFrequency: "TRIMESTRIEL", baseRentHT: 3000, currentRentHT: 3000 }),
      [invoice(d(2022, 1, 1), d(2022, 3, 31), 3000)],
      [],
      ILC,
      NOW,
    )
    expect(r.periods[0].theoreticalRentHT).toBe(3060)
  })

  it("paliers, franchise et loyer progressif : périodes exclues", () => {
    const withStep = computeIndexationArrears(
      lease({ rentSteps: [{ startDate: d(2022, 1, 1), endDate: d(2022, 12, 31), rentHT: 800 }] }),
      [invoice(d(2022, 6, 1), d(2022, 6, 30), 800), invoice(d(2023, 1, 1), d(2023, 1, 31), 1000)],
      [],
      ILC,
      NOW,
    )
    expect(withStep.periods[0]).toMatchObject({ status: "EXCLUDED", note: "Palier de loyer contractuel" })
    expect(withStep.periods[1].status).toBe("UNDER_BILLED")

    const franchise = computeIndexationArrears(
      lease({ startDate: d(2026, 1, 1), rentFreeMonths: 2.5 }),
      [invoice(d(2026, 3, 1), d(2026, 3, 31), 500)],
      [],
      ILC,
      NOW,
    )
    expect(franchise.periods[0].status).toBe("EXCLUDED")

    const progressive = computeIndexationArrears(
      lease({ startDate: d(2025, 1, 1), progressiveRent: [{ months: 24, rentHT: 900 }] }),
      [invoice(d(2026, 2, 1), d(2026, 2, 28), 900)],
      [],
      ILC,
      NOW,
    )
    expect(progressive.periods[0].note).toBe("Loyer progressif contractuel")
  })

  it("avenant de loyer : la chaîne repart du nouveau loyer et de l'indice applicable à sa date", () => {
    const r = computeIndexationArrears(
      lease({ amendments: [{ effectiveDate: d(2024, 1, 1), newRentHT: 1200, amendmentNumber: 2 }] }),
      [invoice(d(2024, 2, 1), d(2024, 2, 29), 1200), invoice(d(2024, 8, 1), d(2024, 8, 31), 1200)],
      [],
      ILC,
      NOW,
    )
    // Indice applicable au 01/01/2024 : ILC T1 2023 (110) ; révision au 01/07/2024 : × 113 / 110.
    expect(r.periods[0].status).toBe("OK")
    expect(r.periods[1].theoreticalRentHT).toBe(1232.73)
    expect(r.theoreticalSteps.some((s) => s.label === "Avenant n° 2 du 01/01/2024")).toBe(true)
  })

  it("plafond contractuel appliqué au loyer théorique", () => {
    const r = computeIndexationArrears(
      lease({ indexationCapPct: 1 }),
      [invoice(d(2022, 1, 1), d(2022, 1, 31), 1000)],
      [],
      ILC,
      NOW,
    )
    expect(r.periods[0].theoreticalRentHT).toBe(1010)
  })

  it("indice manquant : loyer théorique non calculable au-delà de l'échéance bloquée", () => {
    const r = computeIndexationArrears(
      lease(),
      [invoice(d(2026, 6, 1), d(2026, 6, 30), 1000), invoice(d(2026, 7, 1), d(2026, 7, 31), 1000)],
      [],
      ILC.filter((i) => i.year !== 2026),
      NOW,
    )
    expect(r.computableUntil).toEqual(d(2026, 7, 1))
    expect(r.periods[0].status).toBe("UNDER_BILLED")
    expect(r.periods[1].status).toBe("UNKNOWN")
    expect(r.warnings[0]).toContain("01/07/2026")
  })
})

describe("rappels d'indexation — factures", () => {
  it("ignore les annulées et les autres types, déduit les avoirs, signale l'absence de ligne de loyer", () => {
    const r = computeIndexationArrears(
      lease(),
      [
        invoice(d(2026, 8, 1), d(2026, 8, 31), 1000, { status: "ANNULEE" }),
        invoice(d(2026, 8, 1), d(2026, 8, 31), 1000, { invoiceType: "REGULARISATION_CHARGES" }),
        invoice(d(2026, 9, 1), d(2026, 9, 30), 1150, {
          creditNotes: [{ status: "VALIDEE", lines: [{ label: "Loyer Immeuble – Lot 1 — avoir", totalHT: -150 }] }],
        }),
        invoice(d(2026, 10, 1), d(2026, 10, 31), 0, { lines: [{ label: "Provision sur charges", totalHT: 100 }] }),
      ],
      [],
      ILC,
      NOW,
    )
    expect(r.periods).toHaveLength(2)
    expect(r.periods[0]).toMatchObject({ billedRentHT: 1000, differenceHT: 150 })
    expect(r.periods[1]).toMatchObject({ status: "UNKNOWN", billedRentHT: null })
  })

  it("A38 : brouillons ignorés — un appel en brouillon ne crée pas de rappel, un avoir en brouillon ne réduit pas le facturé", () => {
    const draftInvoice = computeIndexationArrears(
      lease(),
      [invoice(d(2026, 8, 1), d(2026, 8, 31), 1000, { status: "BROUILLON" })],
      [],
      ILC,
      NOW,
    )
    expect(draftInvoice.periods).toHaveLength(0)
    expect(draftInvoice.totalUnderBilledHT).toBe(0)

    const draftCredit = computeIndexationArrears(
      lease(),
      [
        invoice(d(2026, 9, 1), d(2026, 9, 30), 1150, {
          creditNotes: [{ status: "BROUILLON", lines: [{ label: "Loyer Immeuble – Lot 1 — avoir", totalHT: -150 }] }],
        }),
      ],
      [],
      ILC,
      NOW,
    )
    expect(draftCredit.periods[0]).toMatchObject({ billedRentHT: 1150, status: "OK" })
  })

  it("loyer du bail d'après les révisions validées : distingue facturation en deçà du bail", () => {
    const r = computeIndexationArrears(
      lease({ currentRentHT: 1150 }),
      [invoice(d(2026, 8, 1), d(2026, 8, 31), 1100)],
      [{ status: "VALIDEE", effectiveDate: d(2026, 7, 1), previousRentHT: 1000, newRentHT: 1150 }],
      ILC,
      NOW,
    )
    expect(r.periods[0]).toMatchObject({ contractualRentHT: 1150, differenceHT: 50, note: "Facturé en deçà du loyer du bail" })
  })

  it("période future ou antérieure à la prescription : ignorée", () => {
    const r = computeIndexationArrears(
      lease(),
      [invoice(d(2021, 6, 1), d(2021, 6, 30), 1000), invoice(d(2027, 1, 1), d(2027, 1, 31), 1000)],
      [],
      ILC,
      NOW,
    )
    expect(r.periods).toHaveLength(0)
    expect(r.prescriptionStart).toEqual(d(2021, 12, 8))
  })
})
