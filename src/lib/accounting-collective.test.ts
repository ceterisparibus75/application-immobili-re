import { describe, expect, it } from "vitest";

import {
  checkCollectiveAccountCode,
  checkTiersCollectiveAccountCode,
  crossesResultBoundary,
  storedAccountType,
  statementAccountClass,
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

describe("frontière résultat / bilan (relecture A389)", () => {
  const aux = (type: string, accountType: string | null = null, collectiveAccountCode: string | null = null) => ({
    code: "LOC009",
    type,
    accountType,
    collectiveAccountCode,
  });

  it("statementAccountClass : collectif, puis classe saisie d'un seul chiffre, puis nature", () => {
    expect(statementAccountClass(aux("AUX", "CHARGE"))).toBe("6");
    expect(statementAccountClass(aux("AUX", "PRODUIT"))).toBe("7");
    expect(statementAccountClass(aux("61", "ACTIF"))).toBe("BILAN");
    expect(statementAccountClass(aux("6", "ACTIF", "411000"))).toBe("4");
    expect(statementAccountClass({ code: "706100", type: "AUX" })).toBe("7");
    expect(statementAccountClass(aux("AUX"))).toBeNull();
  });

  it("crossesResultBoundary : un seul critère, celui du bilan de gestion et des à-nouveaux (A561)", () => {
    // AUX/CHARGE (classe 6) → 411000 : passe du résultat au bilan.
    expect(crossesResultBoundary(aux("AUX", "CHARGE"), aux("4", "CHARGE", "411000"))).toBe(true);
    // Type « 6 » sans collectif (classe 6) → 411000 : passe au bilan.
    expect(crossesResultBoundary(aux("6", "ACTIF"), aux("4", "ACTIF", "411000"))).toBe(true);
    // Collectif 411000 retiré, nature ACTIF : reste au bilan (la classe stockée « 6 » n'est plus lue seule).
    expect(crossesResultBoundary(aux("6", "ACTIF", "411000"), aux("AUX", "ACTIF"))).toBe(false);
    // Aucune : « 61 » / ACTIF → 411000.
    expect(crossesResultBoundary(aux("61", "ACTIF"), aux("4", "ACTIF", "411000"))).toBe(false);
    expect(crossesResultBoundary(aux("AUX"), aux("4", null, "401000"))).toBe(false);
  });

  it("storedAccountType : la classe d'un compte numérique découle du numéro (A561)", () => {
    expect(storedAccountType("706100", "4")).toEqual({ type: "7", corrected: true });
    expect(storedAccountType("706100", "7")).toEqual({ type: "7", corrected: false });
    expect(storedAccountType("512000", "")).toEqual({ type: "5", corrected: false });
    expect(storedAccountType("LOC001", "6")).toEqual({ type: "AUX", corrected: false });
    expect(storedAccountType("LOC001", "6", "411000")).toEqual({ type: "4", corrected: false });
  });

  it("checkTiersCollectiveAccountCode : classe 4 exigée à la saisie, la lecture reste en classes 1 à 5", () => {
    expect(checkTiersCollectiveAccountCode("411000")).toEqual({ ok: true, code: "411000" });
    expect(checkTiersCollectiveAccountCode("512000")).toMatchObject({ ok: false, error: expect.stringContaining("classe 4") });
    expect(checkCollectiveAccountCode("512000")).toEqual({ ok: true, code: "512000" });
  });
});
