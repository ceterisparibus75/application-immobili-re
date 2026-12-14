import { describe, it, expect } from "vitest"
import { shouldPrintLatePaymentPenalties } from "./late-payment-mentions"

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
