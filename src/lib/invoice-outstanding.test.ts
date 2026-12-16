import { describe, it, expect } from "vitest";
import { invoiceOutstanding, invoiceRecovery } from "./invoice-outstanding";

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

describe("invoiceRecovery (A280)", () => {
  const credit = (totalTTC: number) => ({ totalTTC, status: "VALIDEE", invoiceType: "AVOIR", issueDate: new Date("2026-03-05") });

  it("1 000 € − avoir 200 € = 800 € exigibles ; 800 € encaissés : 100 %", () => {
    const r = invoiceRecovery([{ totalTTC: 1000, payments: [{ amount: 800, paidAt: new Date("2026-03-10") }], creditNotes: [credit(-200)] }]);
    expect(r).toEqual({ netDue: 800, outstanding: 0, recovered: 800, rate: 1 });
  });

  it("un trop-perçu n'augmente pas le taux ; rien d'exigible : taux nul", () => {
    expect(invoiceRecovery([{ totalTTC: 100, payments: [{ amount: 150 }] }]).rate).toBe(1);
    expect(invoiceRecovery([]).rate).toBeNull();
  });

  it("à une date d'arrêté, paiements et avoirs postérieurs sont exclus", () => {
    const r = invoiceRecovery(
      [{ totalTTC: 1000, payments: [{ amount: 800, paidAt: new Date("2026-01-03T09:00:00Z") }], creditNotes: [{ ...credit(-200), issueDate: new Date("2026-01-02T09:00:00Z") }] }],
      { asOf: new Date("2025-12-31T12:00:00Z") },
    );
    expect(r).toEqual({ netDue: 1000, outstanding: 1000, recovered: 0, rate: 0 });
  });
});
