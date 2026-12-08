import { describe, it, expect } from "vitest"
import {
  createLeaseSchema,
  updateLeaseSchema,
  getIndexationClauseIssues,
  normalizeIndexQuarter,
  resolveLeaseIndexationRegime,
} from "@/validations/lease"
import { createLotSchema } from "@/validations/lot"
import { markRevisionNotifiedSchema, rejectRevisionSchema, renounceRevisionSchema } from "@/validations/rent-revision"

const VALID_CUID = "clh3x2z4k0000qh8g7z1y2v3t"

const base = {
  lotIds: [VALID_CUID],
  tenantId: VALID_CUID,
  leaseType: "COMMERCIAL_369" as const,
  startDate: "2024-01-01",
  baseRentHT: 1500,
  indexType: "ILC" as const,
  baseIndexValue: 130,
}

describe("I13 — trimestre de référence strict", () => {
  it("normalise les saisies courantes vers « T3 2024 »", () => {
    expect(normalizeIndexQuarter("t3 2024")).toBe("T3 2024")
    expect(normalizeIndexQuarter("3T2024")).toBe("T3 2024")
    expect(normalizeIndexQuarter("T3-2024")).toBe("T3 2024")
    expect(normalizeIndexQuarter("  ")).toBeNull()
  })

  it("accepte « 3T2024 » (normalisé) et refuse « T5 2024 »", () => {
    const ok = createLeaseSchema.safeParse({ ...base, baseIndexQuarter: "3T2024" })
    expect(ok.success && ok.data.baseIndexQuarter).toBe("T3 2024")
    const ko = createLeaseSchema.safeParse({ ...base, baseIndexQuarter: "T5 2024" })
    expect(ko.success).toBe(false)
    if (!ko.success) expect(ko.error.issues[0].message).toMatch(/format attendu/)
  })

  it("updateLease applique la même règle", () => {
    expect(updateLeaseSchema.safeParse({ id: VALID_CUID, baseIndexQuarter: "Q3 2024" }).success).toBe(false)
    expect(updateLeaseSchema.safeParse({ id: VALID_CUID, baseIndexQuarter: "" }).success).toBe(true)
  })
})

describe("M11 — clause d'indexation", () => {
  it("date personnalisée : 31/02 refusé, 29/02 accepté, jour/mois requis", () => {
    expect(
      createLeaseSchema.safeParse({ ...base, revisionDateBasis: "DATE_PERSONNALISEE", revisionCustomMonth: 2, revisionCustomDay: 31 }).success,
    ).toBe(false)
    expect(
      createLeaseSchema.safeParse({ ...base, revisionDateBasis: "DATE_PERSONNALISEE", revisionCustomMonth: 2, revisionCustomDay: 29 }).success,
    ).toBe(true)
    expect(createLeaseSchema.safeParse({ ...base, revisionDateBasis: "DATE_PERSONNALISEE" }).success).toBe(false)
    expect(
      updateLeaseSchema.safeParse({ id: VALID_CUID, revisionDateBasis: "DATE_PERSONNALISEE", revisionCustomMonth: 4, revisionCustomDay: 31 }).success,
    ).toBe(false)
  })

  it("loi 1989 : fréquence 12 mois imposée (type déduit ou régime explicite)", () => {
    expect(createLeaseSchema.safeParse({ ...base, leaseType: "HABITATION", indexType: "IRL", revisionFrequency: 24 }).success).toBe(false)
    expect(createLeaseSchema.safeParse({ ...base, leaseType: "ANAH", indexType: "IRL", revisionFrequency: 12 }).success).toBe(true)
    expect(
      createLeaseSchema.safeParse({ ...base, indexationRegime: "LOI_1989", revisionFrequency: 6 }).success,
    ).toBe(false)
  })

  it("révision triennale : 36 mois minimum", () => {
    expect(getIndexationClauseIssues({ indexType: "ILC", indexationRegime: "REVISION_TRIENNALE", revisionFrequency: 12 })).toHaveLength(1)
    expect(getIndexationClauseIssues({ indexType: "ILC", indexationRegime: "REVISION_TRIENNALE", revisionFrequency: 36 })).toHaveLength(0)
  })

  it("régime explicite, PME et mode de comparaison acceptés", () => {
    const r = createLeaseSchema.safeParse({
      ...base,
      indexationRegime: "ECHELLE_MOBILE",
      tenantIsSme: "on",
      comparisonIndexMode: "MEME_TRIMESTRE_A_PARUTION",
    })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.tenantIsSme).toBe(true)
    expect(createLeaseSchema.safeParse({ ...base, comparisonIndexMode: "AUTRE" }).success).toBe(false)
  })

  it("régime déduit du type de bail", () => {
    expect(resolveLeaseIndexationRegime(null, "MIXTE")).toBe("LOI_1989")
    expect(resolveLeaseIndexationRegime(null, "COMMERCIAL_369")).toBe("ECHELLE_MOBILE")
    expect(resolveLeaseIndexationRegime("CONTRACTUEL", "HABITATION")).toBe("CONTRACTUEL")
  })
})

describe("I7 — classe DPE du lot", () => {
  const lot = { buildingId: VALID_CUID, number: "1", lotType: "APPARTEMENT" as const, area: 40 }
  it("accepte A–G (casse indifférente), vide → null, refuse H", () => {
    const ok = createLotSchema.safeParse({ ...lot, dpeClass: "f" })
    expect(ok.success && ok.data.dpeClass).toBe("F")
    const empty = createLotSchema.safeParse({ ...lot, dpeClass: "" })
    expect(empty.success && empty.data.dpeClass).toBeNull()
    expect(createLotSchema.safeParse({ ...lot, dpeClass: "H" }).success).toBe(false)
  })
})

describe("schémas de révision", () => {
  it("rejet / renonciation : motif obligatoire limité à 1000 caractères", () => {
    expect(rejectRevisionSchema.safeParse({ revisionId: VALID_CUID, reason: "Geste commercial" }).success).toBe(true)
    expect(rejectRevisionSchema.safeParse({ revisionId: VALID_CUID }).success).toBe(false)
    expect(rejectRevisionSchema.safeParse({ revisionId: VALID_CUID, reason: "  " }).success).toBe(false)
    expect(renounceRevisionSchema.safeParse({ revisionId: VALID_CUID, reason: null }).success).toBe(false)
    expect(renounceRevisionSchema.safeParse({ revisionId: VALID_CUID, reason: "x".repeat(1001) }).success).toBe(false)
  })

  it("notification : date convertie, date invalide refusée", () => {
    const ok = markRevisionNotifiedSchema.safeParse({ revisionId: VALID_CUID, notifiedAt: "2026-02-10" })
    expect(ok.success && ok.data.notifiedAt instanceof Date).toBe(true)
    expect(markRevisionNotifiedSchema.safeParse({ revisionId: VALID_CUID, notifiedAt: "n/a" }).success).toBe(false)
  })
})
