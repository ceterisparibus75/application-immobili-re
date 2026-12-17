import { describe, it, expect } from "vitest"
import {
  computeRevisionRecordGap,
  hasRevisionRecordGap,
  isAcceptedRevisionProof,
  lastAcceptedRevisionSendAt,
  proofDatedDemand,
  proofIsDemand,
  proofReferenceDate,
  REVISION_SEND_RESERVATION_SUBJECT,
  revisionSendReservationDecision,
  revisionSendReservationRefusal,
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

// Décision A du 17/12/2026 : réservation d'envoi.
describe("revisionSendReservationRefusal", () => {
  const now = new Date("2026-09-10T10:00:00Z")
  const at = (iso: string) => new Date(iso)
  // Sans précision, une preuve SENDING sans identifiant est une RÉSERVATION (objet provisoire).
  const p = (status: string, providerMessageId: string | null, iso: string) => ({
    status, providerMessageId, createdAt: at(iso), sentAt: at(iso),
    subject: status === "SENDING" && !providerMessageId ? REVISION_SEND_RESERVATION_SUBJECT : "Révision de votre loyer",
  })

  it("aucune preuve : réservation permise", () => {
    expect(revisionSendReservationRefusal([], now)).toBeNull()
  })
  it("SENDING sans identifiant de moins de 10 min : envoi en cours, refus", () => {
    expect(revisionSendReservationRefusal([p("SENDING", null, "2026-09-10T09:50:01Z")], now)).toContain("déjà en cours")
  })
  it("SENDING sans identifiant de 10 min ou plus : abandonnée, permise", () => {
    expect(revisionSendReservationRefusal([p("SENDING", null, "2026-09-10T09:50:00Z")], now)).toBeNull()
  })
  it("SENDING avec identifiant (à vérifier) : envoi accepté", () => {
    expect(revisionSendReservationRefusal([p("SENDING", "e1", "2026-09-01T10:00:00Z")], now)).toContain("Renvoyer")
    expect(revisionSendReservationRefusal([p("SENDING", "e1", "2026-09-01T10:00:00Z")], now, { resend: true })).toBeNull()
  })
  it("envoi accepté de moins de 10 min : refus même pour un renvoi", () => {
    expect(revisionSendReservationRefusal([p("DELIVERED", "e1", "2026-09-10T09:55:00Z")], now, { resend: true })).toContain("vient d'être envoyée")
  })
  it("FAILED, BOUNCED, COMPLAINED : ne bloquent pas", () => {
    for (const status of ["FAILED", "BOUNCED", "COMPLAINED"]) {
      expect(revisionSendReservationRefusal([p(status, "e1", "2026-09-10T09:59:00Z")], now)).toBeNull()
    }
  })
  it("dernier envoi accepté", () => {
    expect(lastAcceptedRevisionSendAt([p("SENT", "e1", "2026-09-01T10:00:00Z"), p("DELIVERED", "e2", "2026-09-05T10:00:00Z"), p("FAILED", null, "2026-09-09T10:00:00Z")])).toEqual(at("2026-09-05T10:00:00Z"))
    expect(lastAcceptedRevisionSendAt([p("SENDING", null, "2026-09-09T10:00:00Z")])).toBeNull()
  })
})

// Décision B du 17/12/2026 : reprise d'une nouvelle demande datée.
describe("nouvelle demande datée dans la reprise", () => {
  const dated = { isDemand: true, datedDemand: { previousEffectiveDate: d(2026, 9, 1).toISOString(), effectiveDate: d(2026, 9, 10).toISOString() } }
  it("proofDatedDemand lit les deux dates, sinon null", () => {
    expect(proofDatedDemand(dated)).toEqual({ previousEffectiveDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 10) })
    expect(proofDatedDemand({ isDemand: true })).toBeNull()
    expect(proofDatedDemand({ datedDemand: { previousEffectiveDate: "x", effectiveDate: "y" } })).toBeNull()
  })
  it("date d'effet pas encore déplacée : la reprise applique la demande datée, sans conflit A536", () => {
    const gap = computeRevisionRecordGap(rev({ status: "VALIDEE" }), [proof({ evidence: dated })])
    expect(gap.demandConflict).toBeUndefined()
    expect(gap.demand).toEqual({
      notifiedAt: d(2026, 9, 10), proofId: "p1",
      datedDemand: { previousEffectiveDate: d(2026, 9, 1), effectiveDate: d(2026, 9, 10) },
    })
  })
  it("date d'effet modifiée entre-temps (autre que l'ancienne) : contrôle A536 habituel", () => {
    const gap = computeRevisionRecordGap(rev({ status: "VALIDEE", effectiveDate: d(2026, 8, 1) }), [proof({ evidence: dated })])
    expect(gap.demand).toBeUndefined()
    expect(gap.demandConflict).toBeTruthy()
  })
})

// Relecture R15 et décision « Renvoyer » du 17/12/2026.
describe("revisionSendReservationDecision — réservation ou envoi incertain", () => {
  const now = new Date("2026-09-10T10:00:00Z")
  const at = (iso: string) => new Date(iso)
  const filled = (iso: string, id = "pu") => ({ id, status: "SENDING", providerMessageId: null, createdAt: at(iso), sentAt: at(iso), subject: "Révision de votre loyer" })
  const reservation = (iso: string) => ({ id: "r", status: "SENDING", providerMessageId: null, createdAt: at(iso), sentAt: at(iso), subject: REVISION_SEND_RESERVATION_SUBJECT })

  it("la règle des 10 minutes ne vaut que pour une réservation à l'objet provisoire", () => {
    expect(revisionSendReservationDecision([reservation("2026-09-10T09:49:00Z")], now)).toEqual({ kind: "new" })
    // Preuve complétée de 11 min, issue incertaine : jamais « abandonnée ».
    const refused = revisionSendReservationDecision([filled("2026-09-10T09:49:00Z")], now)
    expect(refused.kind).toBe("refuse")
    expect(refused.kind === "refuse" && refused.error).toContain("Renvoyer")
  })
  it("issue incertaine, « Renvoyer » dans les 24 h : reprise de la même preuve", () => {
    expect(revisionSendReservationDecision([filled("2026-09-09T10:00:01Z")], now, { resend: true })).toEqual({ kind: "retry", proofId: "pu" })
    expect(revisionSendReservationDecision([filled("2026-09-10T09:59:00Z")], now, { resend: true })).toEqual({ kind: "retry", proofId: "pu" })
  })
  it("issue incertaine, « Renvoyer » 24 h après ou plus : nouvel envoi", () => {
    expect(revisionSendReservationDecision([filled("2026-09-09T10:00:00Z")], now, { resend: true })).toEqual({ kind: "new" })
  })
  it("issue incertaine plus ancienne qu'un envoi accepté : règles de l'envoi accepté", () => {
    const accepted = { id: "pa", status: "DELIVERED", providerMessageId: "e1", createdAt: at("2026-09-09T12:00:00Z"), sentAt: at("2026-09-09T12:00:00Z"), subject: "x" }
    expect(revisionSendReservationDecision([filled("2026-09-09T11:00:00Z"), accepted], now, { resend: true })).toEqual({ kind: "new" })
    expect(revisionSendReservationDecision([filled("2026-09-09T11:00:00Z"), accepted], now).kind).toBe("refuse")
  })
})

describe("proofReferenceDate (défaut 9 : passage de minuit)", () => {
  it("la reprise date la demande à la date de référence de l'envoi, pas à son départ", () => {
    expect(proofReferenceDate({ referenceDate: "2026-09-10T21:59:59.000Z" })).toEqual(new Date("2026-09-10T21:59:59.000Z"))
    expect(proofReferenceDate({})).toBeNull()
    const gap = computeRevisionRecordGap(rev(), [
      proof({ sentAt: new Date("2026-09-10T22:00:30Z"), evidence: { isDemand: true, referenceDate: "2026-09-10T21:59:59.000Z" } }),
    ])
    expect(gap.demand?.notifiedAt).toEqual(new Date("2026-09-10T21:59:59.000Z"))
  })
})
