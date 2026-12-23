import { describe, it, expect } from "vitest";
import { inspectClause, inspectExpense } from "./charge-content";

const water = { amount: 1234.56, buildingId: "A", categoryId: "water", supplierName: "Régie du Nord",
  periodStart: new Date("2023-12-31T23:00Z"), periodEnd: new Date("2024-12-31") };
const text = "Facture Régie du Nord – Eau du 01/01/2024 au 31/12/2024. Total TTC : 1 234,56 €";
const lease = (s: string) => [{ text: s, amendment: false }];

describe("Justification du poste", () => {
  it("retrouve le TTC, le fournisseur, le poste et les dates parisiennes", () => {
    expect(inspectExpense(water, "Eau", [text])).toEqual({ blocks: [], doubts: [] });
  });
  it.each([
    [text.replace("TTC", "HT"), "TTC"],
    [text.replace("234,56", "234,57"), "TTC"],
    [text.replace("Nord", "Sud"), "Fournisseur"],
    [text.replace("Eau", "Gaz"), "Rubrique"],
    [text.replace("01/01", "02/01"), "Période"],
    [text.replace("Facture", "Devis"), "définitive"],
    [null, "indisponible"],
  ])("demande une relecture pour %s", (source, reason) => {
    expect(inspectExpense(water, "Eau", [source]).doubts.join()).toContain(reason);
  });
  it("refuse une facture fournisseur structurée d’un autre immeuble ou au TTC différent", () => {
    const supplier = { ...water, currency: "EUR", amountTTC: water.amount };
    expect(inspectExpense(water, "Eau", [], supplier).blocks).toEqual([]);
    expect(inspectExpense(water, "Eau", [], { ...supplier, amountTTC: 99, buildingId: "B" }).blocks).toHaveLength(2);
  });
});

describe("Clauses par bail", () => {
  const assess = (s: string) => inspectClause(lease(s), "COMMERCIAL_369", "2024-01-01", "Taxe foncière", "SURFACE", 25);
  it("distingue deux attributions opposées pour un même poste", () => {
    expect(assess("Le preneur supporte 25 % de la taxe foncière selon la surface.")).toEqual({ blocks: [], doubts: [] });
    expect(assess("La taxe foncière reste à la charge du bailleur.").blocks.join()).toContain("bailleur");
    expect(assess("Le preneur ne supportera pas la taxe foncière.").blocks.join()).toContain("exclusion");
    expect(assess("La taxe foncière figure sur le relevé.").doubts.join()).toContain("explicite");
  });
  it("repère taux, clés et plafonds discordants", () => {
    const issues = assess("Le preneur paiera 30 % de la taxe foncière selon les tantièmes, plafond 300 €.").doubts.join();
    expect(issues).toContain("Pourcentage");
    expect(issues).toContain("répartition");
    expect(issues).toContain("Plafond");
  });
  it("un transfert écrit ne suffit pas pour un poste propriétaire ou un forfait", () => {
    for (const [type, name] of [["HABITATION", "Taxe foncière"], ["COMMERCIAL_369", "Grosses réparations"]]) {
      expect(inspectClause(lease(name + " à la charge du preneur."), type, "2024-01-01", name).blocks.length).toBeGreaterThan(0);
    }
    expect(inspectClause(lease("Forfait mensuel de charges."), "MEUBLE", "2024-01-01", "Eau").blocks.join()).toContain("Forfait");
    expect(inspectClause([], "MEUBLE", "2024-01-01", "Eau").blocks.join()).toContain("absent");
  });
});
