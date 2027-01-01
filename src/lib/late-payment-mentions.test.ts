import { describe, it, expect } from "vitest"
import { paymentText, paymentNotes, LATE_PAYMENT_MENTION, MENTION_INDEMNITE, MENTION_PENALITES, shouldPrintLatePaymentPenalties } from "./late-payment-mentions"

describe("shouldPrintLatePaymentPenalties (B9)", () => {
  it("imprime les pénalités sur une facture de bail commercial ou professionnel", () => {
    expect(shouldPrintLatePaymentPenalties({ buyer: { siren: "123456789" }, invoiceType: "APPEL_LOYER", isAvoir: false, leaseType: "COMMERCIAL_369" })).toBe(true)
    expect(shouldPrintLatePaymentPenalties({ buyer: { siren: "123456789" }, invoiceType: "REFACTURATION", isAvoir: false, leaseType: "BAIL_PROFESSIONNEL" })).toBe(true)
  })
  it("jamais pour un bail d'habitation (art. 4 i loi 1989)", () => {
    for (const leaseType of ["HABITATION", "MEUBLE", "MOBILITE", "COLOCATION", "MIXTE"]) {
      expect(shouldPrintLatePaymentPenalties({ buyer: { siren: "123456789" }, invoiceType: "APPEL_LOYER", isAvoir: false, leaseType })).toBe(false)
    }
  })
  it("jamais sur une quittance ni un avoir", () => {
    expect(shouldPrintLatePaymentPenalties({ buyer: { siren: "123456789" }, invoiceType: "QUITTANCE", isAvoir: false, leaseType: "COMMERCIAL_369" })).toBe(false)
    expect(shouldPrintLatePaymentPenalties({ buyer: { siren: "123456789" }, invoiceType: "AVOIR", isAvoir: true, leaseType: "COMMERCIAL_369" })).toBe(false)
  })
  it("ne déduit aucune pénalité du seul SIREN quand le bail est inconnu", () => {
    expect(shouldPrintLatePaymentPenalties({ buyer: { siren: "123456789" }, invoiceType: "APPEL_LOYER", isAvoir: false })).toBe(false)
  })
})

describe("LATE_PAYMENT_MENTION", () => {
  it("indique le taux par défaut, le plancher contractuel et l'indemnité de 40 €", () => {
    expect(MENTION_PENALITES).toContain("Banque centrale européenne majoré de 10 points")
    expect(MENTION_PENALITES).toContain("trois fois le taux d'intérêt légal")
    expect(MENTION_INDEMNITE).toContain("40 €")
    expect(LATE_PAYMENT_MENTION).toContain("Pas d'escompte")
  })
  it("conserve la mention générique sans numéro d’article", () => {
    expect(LATE_PAYMENT_MENTION).not.toMatch(/441-10|441-6|alinéa 12/)
  })
})

describe("Décision de présentation commune PDF et XML", () => {
  const base = { invoiceType: "APPEL_LOYER", isAvoir: false, tenant: { siren: "123456789" } };
  it.each([null, "COMMERCIAL_369", "HABITATION"])("aucune pénalité pour un particulier, bail %s", leaseType => {
    const data = { ...base, leaseType, buyer: { privateIndividual: true } };
    expect(paymentText(data)).toBe("");
    expect(paymentNotes(data)).toEqual([]);
  });
  it.each(["AVOIR", "APPEL_LOYER"])("une seule mention d’escompte, %s", invoiceType => {
    const data = { ...base, invoiceType, leaseType: "HABITATION" };
    expect(paymentNotes(data).filter(n => n.subjectCode === "AAB")).toHaveLength(1);
    expect(paymentText(data)).toContain("Pas d'escompte pour paiement anticipé.");
    expect(paymentText(data)).not.toContain("40 €");
  });
  it("sans identifiant fiable, le type commercial ne suffit pas", () => {
    expect(paymentText({ ...base, buyer: { siren: null }, leaseType: "COMMERCIAL_369" })).toBe("");
  });
  it("aucune mention de paiement sur une quittance", () => {
    expect(paymentText({ ...base, invoiceType: "QUITTANCE" })).toBe("");
  });
});
