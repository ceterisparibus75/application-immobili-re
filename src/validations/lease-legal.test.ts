import { describe, it, expect } from "vitest"
import { getLeaseLegalIssues, getDefaultDepositAmount, monthlyRentFromPeriodRent, type LeaseLegalInput } from "./lease-legal"

const base: LeaseLegalInput = {
  leaseType: "HABITATION",
  baseRentHT: 800,
  depositAmount: 800,
  durationMonths: 36,
  paymentFrequency: "MENSUEL",
  billingTerm: "A_ECHOIR",
  vatApplicable: false,
  landlordLegalForm: "PERSONNE_PHYSIQUE",
}

describe("getLeaseLegalIssues — dépôt de garantie", () => {
  it("accepte 1 mois de loyer pour un bail vide", () => {
    expect(getLeaseLegalIssues(base)).toMatchObject({ errors: [], warnings: [] })
  })
  it("refuse plus d'un mois de loyer hors charges pour un bail vide (art. 22)", () => {
    const r = getLeaseLegalIssues({ ...base, depositAmount: 1600 })
    expect(r.errors[0]).toContain("dépasse 1 mois")
    expect(r.errors[0]).toContain("art. 22")
  })
  it("raisonne en loyer mensuel quand le loyer est trimestriel", () => {
    // 2 400 €/trimestre = 800 €/mois ; terme échu : pas d'interdiction art. 22 al. 1
    expect(getLeaseLegalIssues({ ...base, baseRentHT: 2400, paymentFrequency: "TRIMESTRIEL", billingTerm: "ECHU" }).errors).toEqual([])
  })
  it("loyer payable d'avance pour plus de deux mois : avertissement (paiement mensuel de l'art. 7 possible, relecture R13)", () => {
    const r = getLeaseLegalIssues({ ...base, baseRentHT: 2400, paymentFrequency: "TRIMESTRIEL", billingTerm: "A_ECHOIR" })
    expect(r.errors.some((e) => e.includes("plus de deux mois"))).toBe(false)
    expect(r.warnings.some((w) => w.includes("plus de deux mois") && w.includes("art. 7"))).toBe(true)
  })
  it("accepte 2 mois en meublé mais refuse au-delà (art. 25-6)", () => {
    const meuble = { ...base, leaseType: "MEUBLE" as const, durationMonths: 12 }
    expect(getLeaseLegalIssues({ ...meuble, depositAmount: 1600 }).errors).toEqual([])
    expect(getLeaseLegalIssues({ ...meuble, depositAmount: 1700 }).errors[0]).toContain("art. 25-6")
  })
  it("refuse tout dépôt en bail mobilité", () => {
    const r = getLeaseLegalIssues({ ...base, leaseType: "MOBILITE", durationMonths: 6, depositAmount: 100 })
    expect(r.errors[0]).toContain("Bail mobilité")
  })
  it("colocation : avertit au-delà d'un mois, refuse au-delà de deux", () => {
    const coloc = { ...base, leaseType: "COLOCATION" as const, durationMonths: 36 }
    // Case « Logement meublé » non renseignée : avertissement du dépôt + invitation à compléter (16/12/2026).
    const warnings = getLeaseLegalIssues({ ...coloc, depositAmount: 1200 }).warnings
    expect(warnings).toHaveLength(2)
    expect(warnings[1]).toContain("Logement meublé")
    expect(getLeaseLegalIssues({ ...coloc, depositAmount: 2000 }).errors).toHaveLength(1)
  })
  it("pas de plafond légal pour un bail commercial", () => {
    expect(getLeaseLegalIssues({ ...base, leaseType: "COMMERCIAL_369", durationMonths: 108, depositAmount: 10000, vatApplicable: true }).errors).toEqual([])
  })
})

describe("getLeaseLegalIssues — durées", () => {
  it("bail vide : 3 ans minimum", () => {
    expect(getLeaseLegalIssues({ ...base, durationMonths: 24 }).errors[0]).toContain("3 ans")
  })
  it("bail vide, bailleur société commerciale : 6 ans exigés", () => {
    expect(getLeaseLegalIssues({ ...base, landlordLegalForm: "SAS" }).errors[0]).toContain("6 ans")
    expect(getLeaseLegalIssues({ ...base, landlordLegalForm: "SAS", durationMonths: 72 }).errors).toEqual([])
  })
  it("bail vide, bailleur SCI : simple avertissement (SCI familiale)", () => {
    const r = getLeaseLegalIssues({ ...base, landlordLegalForm: "SCI" })
    expect(r.errors).toEqual([])
    expect(r.warnings[0]).toContain("SCI familiale")
  })
  it("bail vide, forme du bailleur inconnue : avertissement", () => {
    const r = getLeaseLegalIssues({ ...base, landlordLegalForm: null })
    expect(r.errors).toEqual([])
    expect(r.warnings).toHaveLength(1)
  })
  it("meublé 1 an, étudiant 9 mois, mobilité 1 à 10 mois", () => {
    expect(getLeaseLegalIssues({ ...base, leaseType: "MEUBLE", durationMonths: 11 }).errors).toHaveLength(1)
    expect(getLeaseLegalIssues({ ...base, leaseType: "ETUDIANT", durationMonths: 9 }).errors).toEqual([])
    expect(getLeaseLegalIssues({ ...base, leaseType: "ETUDIANT", durationMonths: 8 }).errors).toHaveLength(1)
    expect(getLeaseLegalIssues({ ...base, leaseType: "ETUDIANT", durationMonths: 10 }).warnings).toHaveLength(1)
    expect(getLeaseLegalIssues({ ...base, leaseType: "MOBILITE", durationMonths: 11, depositAmount: 0 }).errors).toHaveLength(1)
    expect(getLeaseLegalIssues({ ...base, leaseType: "MOBILITE", durationMonths: 10, depositAmount: 0 }).errors).toEqual([])
  })
  it("commercial ≥ 9 ans, dérogatoire ≤ 3 ans, professionnel ≥ 6 ans", () => {
    const pro = { ...base, depositAmount: 0, vatApplicable: true }
    expect(getLeaseLegalIssues({ ...pro, leaseType: "COMMERCIAL_369", durationMonths: 72 }).errors[0]).toContain("L145-4")
    expect(getLeaseLegalIssues({ ...pro, leaseType: "DEROGATOIRE", durationMonths: 48 }).errors[0]).toContain("L145-5")
    expect(getLeaseLegalIssues({ ...pro, leaseType: "DEROGATOIRE", durationMonths: 36 }).errors).toEqual([])
    expect(getLeaseLegalIssues({ ...pro, leaseType: "BAIL_PROFESSIONNEL", durationMonths: 36 }).errors).toHaveLength(1)
  })
})

describe("getLeaseLegalIssues — TVA", () => {
  it("refuse la TVA sur une location d'habitation nue (art. 261 D)", () => {
    expect(getLeaseLegalIssues({ ...base, vatApplicable: true }).errors[0]).toContain("261 D")
  })
  it("avertit seulement pour un meublé", () => {
    const r = getLeaseLegalIssues({ ...base, leaseType: "MEUBLE", durationMonths: 12, vatApplicable: true })
    expect(r.errors).toEqual([])
    expect(r.warnings[0]).toContain("para-hôtelières")
  })
})

describe("getDefaultDepositAmount / monthlyRentFromPeriodRent", () => {
  it("calcule le dépôt usuel à partir du loyer de la période", () => {
    expect(getDefaultDepositAmount("HABITATION", 800, "MENSUEL")).toBe(800)
    expect(getDefaultDepositAmount("MEUBLE", 2400, "TRIMESTRIEL")).toBe(1600)
    expect(getDefaultDepositAmount("MOBILITE", 800, "MENSUEL")).toBe(0)
    expect(monthlyRentFromPeriodRent(1200, "ANNUEL")).toBe(100)
    expect(monthlyRentFromPeriodRent(1200, null)).toBe(1200)
  })
})
