/// @vitest-environment node
import { describe, expect, it } from "vitest";
import { inspectExpense } from "@/lib/charge-content";

const expense = {
  amount: 1250.45, supplierName: "Énergie du Parc", buildingId: "Lilas", categoryId: "eau",
  periodStart: new Date("2028-01-31T23:00Z"), periodEnd: new Date("2028-02-29T12:00Z"),
};
const supplier = {
  ...expense, amountTTC: 1250.45, currency: "EUR", periodStart: new Date("2028-02-01"),
};
const text = "Facture Energie du Parc — Eau froide du 01/02/2028 au 29/02/2028. ";
const receipt = text + "Total TTC 1 250,45 €";
const clean = { blocks: [], doubts: [] };

describe("Rapprochement des justificatifs de charges", () => {
  it.each(["Total TTC 1 250,45 €", "Montant TTC 1250.45 EUR", "Net à payer 1.250,45 €", "Total à payer 1250,45 €"])(
    "rapproche le montant au centime avec %s", total => {
      expect(inspectExpense(expense, "Eau froide", [text + total], supplier)).toEqual(clean);
    });

  it("compare les jours de Paris de la facture fournisseur même sans texte extrait", () => {
    expect(inspectExpense(expense, "Eau froide", [], supplier)).toEqual(clean);
  });

  it.each([
    { amountTTC: 1250.44 }, { amountTTC: 1250.46 }, { amountTTC: null }, { currency: "USD" },
  ])("signale un montant ou une devise incompatible avec %j", change => {
    const result = inspectExpense(expense, "Eau froide", [], { ...supplier, ...change });
    expect(result.blocks).toEqual([expect.stringContaining("Montant TTC ou devise")]);
  });

  it.each([{ buildingId: "Mimosas" }, { categoryId: "entretien" }])("distingue l’affectation %j", change => {
    const result = inspectExpense(expense, "Eau froide", [], { ...supplier, ...change });
    expect(result.blocks).toEqual([expect.stringContaining("immeuble ou poste")]);
  });

  it.each([
    { change: { supplierName: "Autre régie" }, expected: "Fournisseur" },
    { change: { periodEnd: null }, expected: "Période" },
    { change: { periodStart: new Date("2028-02-02") }, expected: "Période" },
  ])("demande une vérification complémentaire pour $change", ({ change, expected }) => {
    const result = inspectExpense(expense, "Eau froide", [], { ...supplier, ...change });
    expect(result).toEqual({ blocks: [], doubts: [expect.stringContaining(expected)] });
  });

  it.each([
    { document: null, reason: "indisponible" },
    { document: receipt.replace("Facture", "Devis"), reason: "dépense définitive" },
    { document: receipt.replace("Facture", "Avoir"), reason: "signe" },
    { document: receipt.replace("Eau froide", "Chauffage"), reason: "Rubrique" },
    { document: receipt.replace("Energie du Parc", "Autre régie"), reason: "Fournisseur" },
    { document: receipt.replace("250,45", "250,44"), reason: "Total TTC" },
    { document: receipt.replace("29/02", "28/02"), reason: "Période" },
  ])("déduplique le motif $reason sur deux exemplaires", ({ document, reason }) => {
    const result = inspectExpense(expense, "Eau froide", [document, document]);
    expect(result.doubts.filter(message => message.includes(reason))).toHaveLength(1);
    expect(result.doubts).toContainEqual(expect.stringContaining("Ventilation des originaux"));
  });
});
