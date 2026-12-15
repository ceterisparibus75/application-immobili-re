import { describe, it, expect } from "vitest"
import { LATE_PAYMENT_MENTION, MENTION_INDEMNITE, MENTION_PENALITES, shouldPrintLatePaymentPenalties } from "./late-payment-mentions"

describe("shouldPrintLatePaymentPenalties (B9)", () => {
  it("imprime les pénalités sur une facture de bail commercial ou professionnel", () => {
    expect(shouldPrintLatePaymentPenalties({ invoiceType: "APPEL_LOYER", isAvoir: false, leaseType: "COMMERCIAL_369" })).toBe(true)
    expect(shouldPrintLatePaymentPenalties({ invoiceType: "REFACTURATION", isAvoir: false, leaseType: "BAIL_PROFESSIONNEL" })).toBe(true)
  })
  it("jamais pour un bail d'habitation (art. 4 i loi 1989)", () => {
    for (const leaseType of ["HABITATION", "MEUBLE", "MOBILITE", "COLOCATION", "MIXTE"]) {
      expect(shouldPrintLatePaymentPenalties({ invoiceType: "APPEL_LOYER", isAvoir: false, leaseType })).toBe(false)
    }
  })
  it("jamais sur une quittance ni un avoir", () => {
    expect(shouldPrintLatePaymentPenalties({ invoiceType: "QUITTANCE", isAvoir: false, leaseType: "COMMERCIAL_369" })).toBe(false)
    expect(shouldPrintLatePaymentPenalties({ invoiceType: "AVOIR", isAvoir: true, leaseType: "COMMERCIAL_369" })).toBe(false)
  })
  it("conserve les mentions quand le type de bail est inconnu", () => {
    expect(shouldPrintLatePaymentPenalties({ invoiceType: "APPEL_LOYER", isAvoir: false })).toBe(true)
  })
})

describe("LATE_PAYMENT_MENTION", () => {
  it("indique le taux par défaut, le plancher contractuel et l'indemnité de 40 €", () => {
    expect(MENTION_PENALITES).toContain("Banque centrale européenne majoré de 10 points")
    expect(MENTION_PENALITES).toContain("trois fois le taux d'intérêt légal")
    expect(MENTION_INDEMNITE).toContain("40 €")
    expect(LATE_PAYMENT_MENTION).toContain("Pas d'escompte")
  })
  it("ne cite plus d'article abrogé ou erroné (L441-10 abrogé au 01/01/2027, 441-6)", () => {
    expect(LATE_PAYMENT_MENTION).not.toMatch(/441-10|441-6|alinéa 12/)
  })
})
