import { describe, expect, it } from "vitest";
import { classer, correspond, lireIndex, type Ligne } from "./facturier";
const base: Ligne = {
  id: "1",
  sens: "Achat",
  date: "2026-03-01",
  ref: "A",
  tiers: "Société",
  source: "E-mail",
  etat: "PENDING_REVIEW",
  montant: 100,
  devise: "EUR",
  type: "Facture",
  cle: "F1",
  pdf: true,
};
describe("Facturier", () => {
  it("signale deux sources pour la même référence fournisseur sans effacer de ligne", () => {
    const r = classer([
      base,
      { ...base, id: "2", source: "Import", tiers: "SOCIETE ", cle: "f1" },
    ]);
    expect(r.map((x) => x.action)).toEqual([
      "Doublon possible",
      "Doublon possible",
    ]);
  });
  it("distingue sociétés commerciales, ventes et rejets", () => {
    const r = classer([
      base,
      { ...base, tiers: "Autre" },
      { ...base, sens: "Vente" },
      { ...base, etat: "REJECTED" },
    ]);
    expect(r.some((x) => x.action === "Doublon possible")).toBe(false);
  });
  it("filtre sans accents et repère les justificatifs manquants", () => {
    const [x] = classer([{ ...base, pdf: false, etat: "VALIDATED" }]);
    expect(x.action).toBe("PDF à vérifier");
    expect(correspond(x, "Societe")).toBe(true);
  });
  const entry = { id: "123:1", name: "facture.pdf", kind: "Facture probable" };
  const make = (rows: unknown[]) =>
    JSON.stringify({ version: 1, societyId: "s", rows });
  it("déduplique le même message et garde deux pièces homonymes", () =>
    expect(
      lireIndex(make([entry, entry, { ...entry, id: "123:2" }]), "s"),
    ).toHaveLength(2));
  it("refuse les autres périmètres et les lignes étrangères au format", () => {
    expect(() => lireIndex(make([entry]), "t")).toThrow();
    expect(() => lireIndex(make([{ ...entry, kind: "Payé" }]), "s")).toThrow();
  });
});
