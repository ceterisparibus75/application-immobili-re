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
