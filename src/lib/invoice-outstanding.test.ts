import { describe, it, expect } from "vitest";
import { invoiceOutstanding } from "./invoice-outstanding";

describe("invoiceOutstanding", () => {
  it("retourne le TTC quand aucun paiement", () => {
    expect(invoiceOutstanding({ totalTTC: 1000 })).toBe(1000);
  });
  it("déduit les paiements partiels", () => {
    expect(invoiceOutstanding({ totalTTC: 1000, payments: [{ amount: 300 }, { amount: 125.5 }] })).toBe(574.5);
  });
  it("ne descend pas sous zéro", () => {
    expect(invoiceOutstanding({ totalTTC: 100, payments: [{ amount: 150 }] })).toBe(0);
  });
  it("utilise le net attendu en gestion de tiers", () => {
    expect(invoiceOutstanding({ totalTTC: 1000, isThirdPartyManaged: true, expectedNetAmount: 900, payments: [{ amount: 400 }] })).toBe(500);
  });
});

describe("invoiceOutstanding — avoirs rattachés (règle unique du 15/12/2026)", () => {
  it("déduit un avoir total non lettré : plus rien n'est dû", () => {
    expect(invoiceOutstanding({ totalTTC: 1000, creditNotes: [{ totalTTC: -1000, status: "VALIDEE", invoiceType: "AVOIR" }] })).toBe(0);
  });
  it("déduit un avoir partiel déjà lettré (statut PAYE) et les paiements", () => {
    expect(invoiceOutstanding({ totalTTC: 1000, payments: [{ amount: 200 }], creditNotes: [{ totalTTC: -300, status: "PAYE" }] })).toBe(500);
  });
  it("ignore les avoirs en brouillon ou annulés", () => {
    expect(invoiceOutstanding({ totalTTC: 1000, creditNotes: [{ totalTTC: -300, status: "BROUILLON" }, { totalTTC: -200, status: "ANNULEE" }] })).toBe(1000);
  });
  it("ignore un avoir de montant positif (anomalie)", () => {
    expect(invoiceOutstanding({ totalTTC: 1000, creditNotes: [{ totalTTC: 13.04, status: "VALIDEE" }] })).toBe(1000);
  });
  it("ne descend pas sous zéro quand l'avoir dépasse le reste dû (surplus = crédit)", () => {
    expect(invoiceOutstanding({ totalTTC: 1000, payments: [{ amount: 600 }], creditNotes: [{ totalTTC: -1000, status: "VALIDEE" }] })).toBe(0);
  });
  it("gestion de tiers : net attendu moins paiements et avoir", () => {
    expect(invoiceOutstanding({ totalTTC: 1000, isThirdPartyManaged: true, expectedNetAmount: 900, creditNotes: [{ totalTTC: -100, status: "VALIDEE" }] })).toBe(800);
  });
  it("base locataire : le TTC reste la référence en gestion de tiers", () => {
    expect(invoiceOutstanding({ totalTTC: 1000, isThirdPartyManaged: true, expectedNetAmount: 900 }, { basis: "locataire" })).toBe(1000);
  });
  it("accepte des paiements sans montant", () => {
    expect(invoiceOutstanding({ totalTTC: 100, payments: [{ amount: null }, { amount: 40 }] })).toBe(60);
  });
});
