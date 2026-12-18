import { describe, it, expect } from "vitest"
import {
  datedDemandAnniversary,
  datedDemandDeadline,
  datedDemandLateRefusal,
  isDatedDemandCase,
  planRentStepShift,
} from "./revision-dated-demand"

const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)

describe("isDatedDemandCase (décision B du 17/12/2026)", () => {
  const base = { regime: "LOI_1989" as const, status: "VALIDEE", effectiveDate: d(2026, 9, 1), notifiedAt: null }
  it("habitation validée, effet passé, sans demande : oui", () => {
    expect(isDatedDemandCase(base, d(2026, 9, 10))).toBe(true)
  })
  it("le jour de l'effet, demande enregistrée, proposition ou triennale : non", () => {
    expect(isDatedDemandCase(base, d(2026, 9, 1))).toBe(false)
    expect(isDatedDemandCase({ ...base, notifiedAt: d(2026, 8, 20) }, d(2026, 9, 10))).toBe(false)
    expect(isDatedDemandCase({ ...base, status: "PROPOSEE" }, d(2026, 9, 10))).toBe(false)
    expect(isDatedDemandCase({ ...base, regime: "REVISION_TRIENNALE" }, d(2026, 9, 10))).toBe(false)
  })
})

describe("délai d'un an (art. 17-1, I)", () => {
  it("date anniversaire : l'échéance convenue, à défaut la date d'effet", () => {
    expect(datedDemandAnniversary({ scheduledDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 15) })).toEqual(d(2026, 9, 1))
    expect(datedDemandAnniversary({ scheduledDate: null, effectiveDate: d(2026, 9, 15) })).toEqual(d(2026, 9, 15))
  })
  it("dernier jour : même quantième un an après (29 février ramené au 28)", () => {
    expect(datedDemandDeadline(d(2026, 9, 1))).toEqual(d(2027, 9, 1))
    expect(datedDemandDeadline(d(2028, 2, 29))).toEqual(d(2029, 2, 28))
  })
  it("refus le lendemain du dernier jour, avec le motif", () => {
    expect(datedDemandLateRefusal(d(2026, 9, 1), d(2027, 9, 1))).toBeNull()
    const refusal = datedDemandLateRefusal(d(2026, 9, 1), d(2027, 9, 2))
    expect(refusal).toContain("délai d'un an")
    expect(refusal).toContain("réputé avoir renoncé")
    expect(refusal).toContain("Rien n'a été envoyé ni modifié")
  })
})

describe("planRentStepShift", () => {
  const input = { previousEffectiveDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 10), newRentHT: 1040 }
  const initial = { id: "s1", label: "Loyer initial", startDate: d(2025, 9, 1), endDate: d(2026, 8, 31), rentHT: 1000 }
  const revised = { id: "s2", label: "Révision du 01/09/2026", startDate: d(2026, 9, 1), endDate: null, rentHT: 1040 }

  it("bail sans palier : rien à faire", () => {
    expect(planRentStepShift([], input)).toEqual({ ok: true, updates: [] })
  })
  it("palier révisé déplacé, palier précédent arrêté la veille", () => {
    expect(planRentStepShift([initial, revised], input)).toEqual({
      ok: true,
      updates: [
        { id: "s2", data: { startDate: d(2026, 9, 10), label: "Révision du 10/09/2026" } },
        { id: "s1", data: { endDate: d(2026, 9, 9) } },
      ],
    })
  })
  it("palier révisé introuvable, autre palier dans l'intervalle ou palier révisé déjà clos : refus", () => {
    expect(planRentStepShift([initial], input).ok).toBe(false)
    const between = { id: "s3", label: "Franchise", startDate: d(2026, 9, 5), endDate: null, rentHT: 0 }
    expect(planRentStepShift([initial, revised, between], input).ok).toBe(false)
    expect(planRentStepShift([initial, { ...revised, endDate: d(2026, 9, 5) }], input).ok).toBe(false)
  })
})

// Décision du 17/12/2026 (relecture R15) : dernier jour du délai d'un an = même quantième,
// inclus, apprécié au jour de Paris (01/09/2026 → 01/09/2027 inclus).
describe("délai d'un an : 01/09/2026 → 01/09/2027 inclus (jour de Paris)", () => {
  it("le 01/09/2027 à 23 h 30 à Paris : dans le délai ; le 02/09/2027 à 0 h 30 à Paris : hors délai", () => {
    expect(datedDemandLateRefusal(d(2026, 9, 1), new Date("2027-09-01T21:30:00Z"))).toBeNull()
    expect(datedDemandLateRefusal(d(2026, 9, 1), new Date("2027-09-01T22:30:00Z"))).toContain("a expiré le 01/09/2027")
  })
})
