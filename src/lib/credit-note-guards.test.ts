import { describe, it, expect } from "vitest";
import { computeCreditNoteSurplus, creditNoteSignError, creditNoteSurplusMessage, hasCreditNoteSurplus } from "./credit-note-guards";

describe("creditNoteSignError — un avoir est toujours négatif", () => {
  it("accepte un montant négatif", () => {
    expect(creditNoteSignError(-13.04)).toBeNull();
  });
  it("refuse un montant positif (cas MTGFINVAV-2026-0001, +13,04 €)", () => {
    const err = creditNoteSignError(13.04);
    expect(err).toMatch(/montant négatif/);
    expect(err).toContain("13,04");
  });
  it("refuse un montant nul", () => {
    expect(creditNoteSignError(0)).not.toBeNull();
  });
  it("refuse un montant arrondi à zéro", () => {
    expect(creditNoteSignError(-0.001)).not.toBeNull();
  });
});

describe("computeCreditNoteSurplus — avoir et reste dû de la facture d'origine", () => {
  it("avoir total sur facture impayée : aucun surplus", () => {
    const s = computeCreditNoteSurplus(-1000, { status: "ENVOYEE", totalTTC: 1000 });
    expect(s).toEqual({ resteDu: 1000, credit: 1000, surplus: 0 });
    expect(hasCreditNoteSurplus(s)).toBe(false);
  });
  it("avoir partiel : aucun surplus", () => {
    expect(hasCreditNoteSurplus(computeCreditNoteSurplus(-200, { status: "EN_RETARD", totalTTC: 1000 }))).toBe(false);
  });
  it("facture déjà payée en partie : surplus = avoir − reste dû", () => {
    const s = computeCreditNoteSurplus(-1000, { status: "PARTIELLEMENT_PAYE", totalTTC: 1000, payments: [{ amount: 600 }] });
    expect(s).toEqual({ resteDu: 400, credit: 1000, surplus: 600 });
    expect(hasCreditNoteSurplus(s)).toBe(true);
    expect(creditNoteSurplusMessage(s, "FAC-2026-0001")).toMatch(/400,00.*600,00/);
  });
  it("facture soldée : l'avoir entier est un crédit", () => {
    const s = computeCreditNoteSurplus(-500, { status: "PAYE", totalTTC: 500, payments: [{ amount: 500 }] });
    expect(s.surplus).toBe(500);
    expect(creditNoteSurplusMessage(s, "FAC-1")).toMatch(/déjà soldée/);
  });
  it("tient compte des autres avoirs émis sur la facture", () => {
    const s = computeCreditNoteSurplus(-300, { status: "ENVOYEE", totalTTC: 1000, creditNotes: [{ totalTTC: -800, status: "VALIDEE" }] });
    expect(s).toEqual({ resteDu: 200, credit: 300, surplus: 100 });
  });
  it("base locataire (TTC) même en gestion de tiers, comme le lettrage", () => {
    const s = computeCreditNoteSurplus(-1000, { status: "ENVOYEE", totalTTC: 1000, payments: [] });
    expect(s.resteDu).toBe(1000);
  });
});
