import { describe, it, expect } from "vitest"
import {
  computeRevisionRecordGap,
  hasRevisionRecordGap,
  isAcceptedRevisionProof,
  proofIsDemand,
} from "./revision-notification-record"

const d = (y: number, m: number, day: number): Date => new Date(y, m - 1, day)
const proof = (over: Record<string, unknown> = {}) => ({
  id: "p1", sentAt: d(2026, 9, 10), status: "SENT", providerMessageId: "e1", attachmentStoragePath: null, evidence: { isDemand: true }, ...over,
})
const rev = (over: Record<string, unknown> = {}) => ({
  status: "PROPOSEE", regime: "LOI_1989" as const, effectiveDate: d(2026, 9, 1), notifiedAt: null, notificationFileUrl: null, ...over,
})

describe("isAcceptedRevisionProof", () => {
  it("accepte SENT, DELIVERY_DELAYED, DELIVERED et SENDING avec identifiant du prestataire", () => {
    for (const status of ["SENT", "DELIVERY_DELAYED", "DELIVERED"]) expect(isAcceptedRevisionProof({ status, providerMessageId: null })).toBe(true)
    expect(isAcceptedRevisionProof({ status: "SENDING", providerMessageId: "e1" })).toBe(true)
    expect(isAcceptedRevisionProof({ status: "SENDING", providerMessageId: null })).toBe(false)
  })
  it("écarte FAILED, BOUNCED et COMPLAINED", () => {
    for (const status of ["FAILED", "BOUNCED", "COMPLAINED"]) expect(isAcceptedRevisionProof({ status, providerMessageId: "e1" })).toBe(false)
  })
})

describe("proofIsDemand", () => {
  it("lit evidence.isDemand, sinon le régime inscrit à l'envoi, sinon non", () => {
    expect(proofIsDemand({ isDemand: false, regime: "LOI_1989" })).toBe(false)
    expect(proofIsDemand({ regime: "REVISION_TRIENNALE" })).toBe(false)
    expect(proofIsDemand({ regime: "LOI_1989" })).toBe(true)
    expect(proofIsDemand(null)).toBe(false)
  })
})

describe("computeRevisionRecordGap", () => {
  it("date de demande manquante : première preuve acceptée qui valait demande", () => {
    const gap = computeRevisionRecordGap(rev(), [proof({ id: "p2", sentAt: d(2026, 9, 12) }), proof({ id: "p1", evidence: { isDemand: false } })])
    expect(gap.demand).toEqual({ notifiedAt: d(2026, 9, 12), proofId: "p2" })
  })
  it("révision validée et demande postérieure à l'effet : conflit, pas d'écriture ni d'indicateur", () => {
    const gap = computeRevisionRecordGap(rev({ status: "VALIDEE" }), [proof()])
    expect(gap.demand).toBeUndefined()
    expect(gap.demandConflict).toContain("01/09/2026")
    expect(hasRevisionRecordGap(gap)).toBe(false)
  })
  it("dernier courrier accepté à reporter ; rien si déjà reflété", () => {
    const proofs = [proof({ attachmentStoragePath: "a.pdf" }), proof({ id: "p2", sentAt: d(2026, 9, 12), attachmentStoragePath: "b.pdf" })]
    expect(computeRevisionRecordGap(rev({ notifiedAt: d(2026, 9, 10) }), proofs).fileUrl).toBe("b.pdf")
    expect(hasRevisionRecordGap(computeRevisionRecordGap(rev({ notifiedAt: d(2026, 9, 10), notificationFileUrl: "b.pdf" }), proofs))).toBe(false)
  })
})

import { isEffectWithoutDemand } from "./rent-revision-proposal"

describe("isEffectWithoutDemand (décision « Courriel informatif » du 16/12/2026)", () => {
  const base = { regime: "LOI_1989" as const, status: "VALIDEE", effectiveDate: d(2026, 9, 1), notifiedAt: null }
  it("validée, effet passé, aucune demande : écart signalé", () => {
    expect(isEffectWithoutDemand(base, d(2026, 9, 10))).toBe(true)
    expect(isEffectWithoutDemand({ ...base, regime: "REVISION_TRIENNALE" }, d(2026, 9, 10))).toBe(true)
  })
  it("pas d'écart : jour de l'effet, demande enregistrée, proposition ou échelle mobile", () => {
    expect(isEffectWithoutDemand(base, d(2026, 9, 1))).toBe(false)
    expect(isEffectWithoutDemand({ ...base, notifiedAt: d(2026, 8, 20) }, d(2026, 9, 10))).toBe(false)
    expect(isEffectWithoutDemand({ ...base, status: "PROPOSEE" }, d(2026, 9, 10))).toBe(false)
    expect(isEffectWithoutDemand({ ...base, regime: "ECHELLE_MOBILE" }, d(2026, 9, 10))).toBe(false)
  })
})
