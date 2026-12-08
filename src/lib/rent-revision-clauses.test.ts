import { describe, it, expect } from "vitest"
import {
  applyContractualIndexationClauses,
  computeRevisionProposal,
  type RevisionLeaseInput,
  type RevisionProposalContext,
} from "./rent-revision-proposal"

// Clauses particulières : hausse uniquement, plancher et plafond contractuels.

const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)

function lease(overrides: Partial<RevisionLeaseInput> = {}): RevisionLeaseInput {
  return {
    id: "lease-1",
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    indexationRegime: null,
    indexType: "ILC",
    baseIndexValue: 100,
    baseIndexQuarter: "T1 2023",
    currentRentHT: 1000,
    baseRentHT: 1000,
    startDate: d(2023, 7, 1),
    revisionFrequency: 12,
    revisionDateBasis: "DATE_SIGNATURE",
    ...overrides,
  }
}

const ctx = (overrides: Partial<RevisionProposalContext> = {}): RevisionProposalContext => ({
  indices: [],
  revisions: [],
  ...overrides,
})

const ilc = (v2024: number) => [
  { quarter: 1, year: 2023, value: 100 },
  { quarter: 1, year: 2024, value: v2024 },
]
const now = d(2024, 7, 15)
const codes = (p: { alerts: Array<{ code: string }> }) => p.alerts.map((a) => a.code)

describe("hausse uniquement", () => {
  it("échelle mobile : baisse neutralisée, alerte juridique", () => {
    const p = computeRevisionProposal(lease({ indexationUpOnly: true }), ctx({ now, indices: ilc(97) }))
    expect(p.newRentHT).toBe(1000)
    expect(p.blockReason?.code).toBe("NO_CHANGE")
    expect(p.contractualBound).toEqual({ kind: "UP_ONLY", pct: 0 })
    expect(codes(p)).toContain("UP_ONLY_CLAUSE_RISK")
    expect(p.alerts.find((a) => a.code === "UP_ONLY_CLAUSE_RISK")?.message).toContain("14 janv. 2016")
  })

  it("échelle mobile : la hausse s'applique normalement, l'alerte reste affichée", () => {
    const p = computeRevisionProposal(lease({ indexationUpOnly: true }), ctx({ now, indices: ilc(104) }))
    expect(p.newRentHT).toBe(1040)
    expect(p.contractualBound).toBeNull()
    expect(codes(p)).toContain("UP_ONLY_CLAUSE_RISK")
  })

  it("révision triennale : alerte juridique également", () => {
    const r = applyContractualIndexationClauses({
      regime: "REVISION_TRIENNALE",
      factor: 0.98,
      revisionCount: 1,
      legalCeiling: null,
      upOnly: true,
    })
    expect(r.factor).toBe(1)
    expect(r.alerts.map((a) => a.code)).toContain("UP_ONLY_CLAUSE_RISK")
  })

  it("contractuel : appliquée sans alerte de requalification", () => {
    const p = computeRevisionProposal(
      lease({ indexationRegime: "CONTRACTUEL", indexationUpOnly: true }),
      ctx({ now, indices: ilc(97) }),
    )
    expect(p.newRentHT).toBe(1000)
    expect(codes(p)).not.toContain("UP_ONLY_CLAUSE_RISK")
  })

  it("loi 1989 : option ignorée, la baisse de l'IRL s'applique", () => {
    const p = computeRevisionProposal(
      lease({
        leaseType: "HABITATION",
        indexType: "IRL",
        baseIndexQuarter: "T3 2022",
        startDate: d(2023, 1, 1),
        indexationUpOnly: true,
      }),
      ctx({
        now: d(2024, 1, 5),
        indices: [
          { quarter: 3, year: 2022, value: 136.27 },
          { quarter: 3, year: 2023, value: 132 },
        ],
      }),
    )
    expect(p.newRentHT).toBeLessThan(1000)
    expect(p.contractualBound).toBeNull()
    expect(codes(p)).toContain("UP_ONLY_CLAUSE_IGNORED")
  })
})

describe("plafond contractuel", () => {
  it("plus restrictif que l'indice", () => {
    const p = computeRevisionProposal(lease({ indexationCapPct: 2 }), ctx({ now, indices: ilc(104) }))
    expect(p.newRentHT).toBe(1020)
    expect(p.contractualBound).toEqual({ kind: "CAP", pct: 2 })
    expect(codes(p)).toContain("CONTRACT_CAP_APPLIED")
    expect(p.formula).toContain("plafond contractuel +2 %")
  })

  it("combiné au plafond légal : le plus restrictif l'emporte (par échéance couverte)", () => {
    const sme = lease({ baseIndexQuarter: "T1 2022", startDate: d(2022, 7, 1), tenantIsSme: true })
    const indices = [
      { quarter: 1, year: 2022, value: 100 },
      { quarter: 1, year: 2023, value: 110 },
      { quarter: 1, year: 2024, value: 115.5 },
    ]
    // Contrat 2 %/révision sur 2 échéances (1,02² = 1,0404) < légal 3,5 %/an (1,035² = 1,071225).
    const contract = computeRevisionProposal({ ...sme, indexationCapPct: 2 }, ctx({ now, indices }))
    expect(contract.newRentHT).toBe(1040.4)
    expect(codes(contract)).toEqual(expect.arrayContaining(["LEGAL_CAP_APPLIED", "CONTRACT_CAP_APPLIED"]))
    expect(contract.formula).toContain("× 2 échéances")
    // Contrat 5 % : moins restrictif que le plafond légal, sans effet.
    const legal = computeRevisionProposal({ ...sme, indexationCapPct: 5 }, ctx({ now, indices }))
    expect(legal.newRentHT).toBe(1071.23)
    expect(legal.contractualBound).toBeNull()
    expect(codes(legal)).not.toContain("CONTRACT_CAP_APPLIED")
  })

  it("taux fixe : plafond appliqué", () => {
    const p = computeRevisionProposal(
      lease({
        indexType: "POURCENTAGE_FIXE",
        baseIndexValue: null,
        baseIndexQuarter: null,
        fixedAnnualIndexationRate: 3,
        indexationCapPct: 2,
        startDate: d(2023, 1, 1),
      }),
      ctx({ now: d(2024, 1, 5) }),
    )
    expect(p.newRentHT).toBe(1020)
    expect(codes(p)).toContain("CONTRACT_CAP_APPLIED")
  })
})

describe("plancher contractuel", () => {
  it("négatif : limite la baisse, sans alerte de requalification", () => {
    const p = computeRevisionProposal(lease({ indexationFloorPct: -1 }), ctx({ now, indices: ilc(97) }))
    expect(p.newRentHT).toBe(990)
    expect(p.contractualBound).toEqual({ kind: "FLOOR", pct: -1 })
    expect(codes(p)).toContain("CONTRACT_FLOOR_APPLIED")
    expect(codes(p)).not.toContain("UP_ONLY_CLAUSE_RISK")
  })

  it("positif : appliqué même à indice inchangé, signalé comme une clause à la hausse", () => {
    const p = computeRevisionProposal(lease({ indexationFloorPct: 1 }), ctx({ now, indices: ilc(100) }))
    expect(p.blockReason).toBeNull()
    expect(p.newRentHT).toBe(1010)
    expect(codes(p)).toEqual(expect.arrayContaining(["CONTRACT_FLOOR_APPLIED", "UP_ONLY_CLAUSE_RISK"]))
  })

  it("limité par le plafond légal", () => {
    const sme = lease({ baseIndexQuarter: "T1 2022", startDate: d(2022, 7, 1), tenantIsSme: true, indexationFloorPct: 5 })
    const p = computeRevisionProposal(
      sme,
      ctx({
        now,
        indices: [
          { quarter: 1, year: 2022, value: 100 },
          { quarter: 1, year: 2023, value: 102 },
          { quarter: 1, year: 2024, value: 104 },
        ],
      }),
    )
    // Plancher 1,05² = 1,1025 au-delà du plafond légal 1,035² = 1,071225 : le légal prévaut.
    expect(p.newRentHT).toBe(1071.23)
    expect(p.formula).toContain("limité par le plafond légal")
  })

  it("loi 1989 : plancher ignoré, plafond appliqué", () => {
    const hab = lease({ leaseType: "HABITATION", indexType: "IRL", baseIndexQuarter: "T3 2024", startDate: d(2025, 1, 1) })
    const indices = [
      { quarter: 3, year: 2024, value: 100 },
      { quarter: 3, year: 2025, value: 100.5 },
    ]
    const floored = computeRevisionProposal({ ...hab, indexationFloorPct: 1 }, ctx({ now: d(2026, 1, 5), indices }))
    expect(floored.newRentHT).toBe(1005)
    expect(codes(floored)).toContain("CONTRACT_FLOOR_IGNORED")
    const capped = computeRevisionProposal({ ...hab, indexationCapPct: 0.2 }, ctx({ now: d(2026, 1, 5), indices }))
    expect(capped.newRentHT).toBe(1002)
    expect(codes(capped)).toContain("CONTRACT_CAP_APPLIED")
  })
})
