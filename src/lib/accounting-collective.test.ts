import { describe, expect, it } from "vitest";

import {
  checkCollectiveAccountCode,
  collectiveAccountClass,
  collectiveAccountOptions,
  isAuxiliaryAccountCode,
  suggestCollectiveAccount,
} from "./accounting-collective";

describe("compte collectif des comptes auxiliaires (décision du 16/12/2026, A390)", () => {
  it("reconnaît un compte auxiliaire à son code non numérique", () => {
    expect(isAuxiliaryAccountCode("LOC001")).toBe(true);
    expect(isAuxiliaryAccountCode(" CAJHOLD")).toBe(true);
    expect(isAuxiliaryAccountCode("0123")).toBe(true);
    expect(isAuxiliaryAccountCode("411000")).toBe(false);
  });

  it("valide un collectif de bilan à 3-10 chiffres", () => {
    expect(checkCollectiveAccountCode(" 411 000 ")).toEqual({ ok: true, code: "411000" });
    expect(checkCollectiveAccountCode("41").ok).toBe(false);
    expect(checkCollectiveAccountCode("LOC").ok).toBe(false);
    expect(checkCollectiveAccountCode("706100")).toMatchObject({ ok: false, error: expect.stringContaining("classes 1 à 5") });
    expect(collectiveAccountClass("401000")).toBe("4");
    expect(collectiveAccountClass("706100")).toBeNull();
    expect(collectiveAccountClass(null)).toBeNull();
  });

  it("propose 411 pour un locataire et 401 pour un fournisseur, rien sinon", () => {
    expect(suggestCollectiveAccount("LOC001", "Dupont")).toBe("411000");
    expect(suggestCollectiveAccount("X12", "Client Martin")).toBe("411000");
    expect(suggestCollectiveAccount("FOU-EDF", "EDF")).toBe("401000");
    expect(suggestCollectiveAccount("X13", "Fournisseur plomberie")).toBe("401000");
    expect(suggestCollectiveAccount("CAJHOLD", "AJ HOLD")).toBeNull();
    // Compte du plan commençant par le préfixe préféré.
    expect(suggestCollectiveAccount("LOC001", "Dupont", ["411100", "411200", "512000"])).toBe("411100");
  });

  it("liste les comptes de tiers du plan, plus 411000 et 401000 s'ils manquent", () => {
    expect(collectiveAccountOptions([{ code: "512000", label: "Banque" }, { code: "467000", label: "Divers" }])).toEqual([
      { code: "401000", label: "Fournisseurs" },
      { code: "411000", label: "Locataires" },
      { code: "467000", label: "Divers" },
    ]);
    expect(collectiveAccountOptions([{ code: "411100", label: "Locataires habitation" }]).map((o) => o.code)).toEqual([
      "401000",
      "411100",
    ]);
  });
});
