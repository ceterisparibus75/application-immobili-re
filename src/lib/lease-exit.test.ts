import { describe, it, expect } from "vitest"
import {
  canReduceNotice,
  computeDepositLatePenalty,
  computeDepositRefundDueDate,
  computeFinalStatement,
  computeNotice,
  getNoticeRule,
} from "./lease-exit"

const d = (s: string) => new Date(`${s}T00:00:00.000Z`)

describe("getNoticeRule / canReduceNotice", () => {
  it("bail vide : 3 mois locataire (1 mois réduit), 6 mois bailleur", () => {
    expect(getNoticeRule("HABITATION", "LOCATAIRE").months).toBe(3)
    expect(getNoticeRule("HABITATION", "LOCATAIRE", true).months).toBe(1)
    expect(getNoticeRule("HABITATION", "BAILLEUR").months).toBe(6)
    expect(canReduceNotice("HABITATION", "LOCATAIRE")).toBe(true)
    expect(canReduceNotice("HABITATION", "BAILLEUR")).toBe(false)
    expect(canReduceNotice("MEUBLE", "LOCATAIRE")).toBe(false)
  })
  it("meublé : 1 mois locataire, 3 mois bailleur ; mobilité : bailleur sans congé", () => {
    expect(getNoticeRule("MEUBLE", "LOCATAIRE").months).toBe(1)
    expect(getNoticeRule("MEUBLE", "BAILLEUR").months).toBe(3)
    expect(getNoticeRule("MOBILITE", "BAILLEUR").months).toBeNull()
  })
  it("commercial et professionnel : 6 mois", () => {
    expect(getNoticeRule("COMMERCIAL_369", "LOCATAIRE").months).toBe(6)
    expect(getNoticeRule("BAIL_PROFESSIONNEL", "BAILLEUR").months).toBe(6)
    expect(getNoticeRule("PRECAIRE", "LOCATAIRE").months).toBe(0)
  })
})

describe("computeNotice", () => {
  const common = { leaseStartDate: d("2024-01-01"), currentTermEnd: d("2027-01-01") }
  it("locataire bail vide : sortie 3 mois après réception", () => {
    const r = computeNotice({ ...common, leaseType: "HABITATION", givenBy: "LOCATAIRE", noticeDate: d("2026-03-10") })
    expect(r.exitDate).toEqual(d("2026-06-10"))
  })
  it("préavis réduit refusé hors bail vide", () => {
    const r = computeNotice({ ...common, leaseType: "MEUBLE", givenBy: "LOCATAIRE", noticeDate: d("2026-03-10"), reducedNotice: true })
    expect(r.rule.months).toBe(1)
    const r2 = computeNotice({ ...common, leaseType: "HABITATION", givenBy: "BAILLEUR", noticeDate: d("2026-03-10"), reducedNotice: true })
    expect(r2.rule.months).toBe(6)
  })
  it("bailleur : sortie au terme, avertissement si le congé est tardif", () => {
    const ok = computeNotice({ ...common, leaseType: "HABITATION", givenBy: "BAILLEUR", noticeDate: d("2026-05-01") })
    expect(ok.exitDate).toEqual(d("2027-01-01"))
    expect(ok.warnings).toEqual([])
    const late = computeNotice({ ...common, leaseType: "HABITATION", givenBy: "BAILLEUR", noticeDate: d("2026-09-01") })
    expect(late.warnings[0]).toContain("moins de 6 mois")
  })
  it("locataire commercial : fin de la période triennale", () => {
    const r = computeNotice({ leaseType: "COMMERCIAL_369", givenBy: "LOCATAIRE", noticeDate: d("2026-03-01"), leaseStartDate: d("2024-01-01"), currentTermEnd: d("2033-01-01") })
    // Triennale au 31/12/2026 : préavis de 6 mois respecté (fin 01/09/2026).
    expect(r.exitDate).toEqual(d("2026-12-31"))
    const late = computeNotice({ leaseType: "COMMERCIAL_369", givenBy: "LOCATAIRE", noticeDate: d("2026-08-01"), leaseStartDate: d("2024-01-01"), currentTermEnd: d("2033-01-01") })
    expect(late.exitDate).toEqual(d("2029-12-31"))
  })
  it("bailleur commercial en tacite prolongation : dernier jour d'un trimestre civil", () => {
    const r = computeNotice({ leaseType: "COMMERCIAL_369", givenBy: "BAILLEUR", noticeDate: d("2026-02-10"), leaseStartDate: d("2015-01-01"), currentTermEnd: null })
    expect(r.exitDate).toEqual(d("2026-09-30"))
  })
  it("bail mobilité, congé du bailleur : impossible", () => {
    const r = computeNotice({ ...common, leaseType: "MOBILITE", givenBy: "BAILLEUR", noticeDate: d("2026-03-10") })
    expect(r.rule.months).toBeNull()
    expect(r.warnings).toHaveLength(1)
  })
})

describe("dépôt de garantie (art. 22)", () => {
  it("échéance : 1 mois si conforme, 2 mois sinon", () => {
    expect(computeDepositRefundDueDate(d("2026-01-31"), true)).toEqual(d("2026-02-28"))
    expect(computeDepositRefundDueDate(d("2026-01-15"), false)).toEqual(d("2026-03-15"))
  })
  it("majoration de 10 % du loyer mensuel par mois commencé", () => {
    expect(computeDepositLatePenalty({ leaseType: "HABITATION", monthlyRentHT: 800, dueDate: d("2026-03-15"), referenceDate: d("2026-03-15") }).amount).toBe(0)
    expect(computeDepositLatePenalty({ leaseType: "HABITATION", monthlyRentHT: 800, dueDate: d("2026-03-15"), referenceDate: d("2026-03-16") })).toEqual({ monthsLate: 1, amount: 80 })
    expect(computeDepositLatePenalty({ leaseType: "MEUBLE", monthlyRentHT: 800, dueDate: d("2026-03-15"), referenceDate: d("2026-05-16") })).toEqual({ monthsLate: 3, amount: 240 })
  })
  it("pas de majoration légale hors loi de 1989", () => {
    expect(computeDepositLatePenalty({ leaseType: "COMMERCIAL_369", monthlyRentHT: 3000, dueDate: d("2026-03-15"), referenceDate: d("2026-09-16") }).amount).toBe(0)
  })
})

describe("computeFinalStatement", () => {
  it("dépôt − retenues − solde dû = montant à restituer", () => {
    const r = computeFinalStatement({ depositHeld: 1000, retentions: [{ reason: "Peinture", amount: 250 }], tenantBalance: 100, draftInvoicesTTC: 300, refundsPaid: 0, latePenalty: 0 })
    expect(r.totalRetentions).toBe(250)
    expect(r.balanceDue).toBe(400)
    expect(r.remainingToRefund).toBe(350)
    expect(r.remainingDueByTenant).toBe(0)
  })
  it("reste dû par le locataire quand les sommes dues dépassent le dépôt", () => {
    const r = computeFinalStatement({ depositHeld: 500, retentions: [], tenantBalance: 800, draftInvoicesTTC: 0, refundsPaid: 0, latePenalty: 0 })
    expect(r.remainingDueByTenant).toBe(300)
    expect(r.remainingToRefund).toBe(0)
  })
  it("tient compte de la majoration et des restitutions déjà versées", () => {
    const r = computeFinalStatement({ depositHeld: 800, retentions: [], tenantBalance: -50, draftInvoicesTTC: 0, refundsPaid: 500, latePenalty: 80 })
    expect(r.net).toBe(930)
    expect(r.remainingToRefund).toBe(430)
  })
})
