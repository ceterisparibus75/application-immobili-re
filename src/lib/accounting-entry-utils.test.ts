import { describe, expect, it } from "vitest";

import { calculateJournalEntryTotals, getBalancingPatch } from "./accounting-entry-utils";

describe("calculateJournalEntryTotals", () => {
  it("calcule les totaux et l'écart arrondis au centime", () => {
    const result = calculateJournalEntryTotals([
      { debit: "1000.005", credit: "" },
      { debit: "", credit: "400" },
    ]);

    expect(result).toEqual({
      totalDebit: 1000.01,
      totalCredit: 400,
      difference: 600.01,
      isBalanced: false,
    });
  });
});

describe("getBalancingPatch", () => {
  it("retourne un débit à ajouter quand le crédit est supérieur", () => {
    const result = getBalancingPatch([
      { debit: "", credit: "250" },
    ]);

    expect(result).toEqual({ debit: "250.00", credit: "" });
  });

  it("retourne un crédit à ajouter quand le débit est supérieur", () => {
    const result = getBalancingPatch([
      { debit: "99.9", credit: "" },
    ]);

    expect(result).toEqual({ debit: "", credit: "99.90" });
  });

  it("ne retourne rien quand l'écriture est déjà équilibrée", () => {
    const result = getBalancingPatch([
      { debit: "100", credit: "" },
      { debit: "", credit: "100" },
    ]);

    expect(result).toBeNull();
  });
});

describe("équilibre au centime à la saisie (audit A295)", () => {
  it("10,00 € contre 10,01 € n'est pas équilibré et propose d'ajouter 0,01 €", () => {
    const lines = [
      { debit: "10", credit: "" },
      { debit: "", credit: "10.01" },
    ];
    expect(calculateJournalEntryTotals(lines)).toMatchObject({ isBalanced: false, difference: 0.01 });
    expect(getBalancingPatch(lines)).toEqual({ debit: "0.01", credit: "" });
  });

  it("0,1 + 0,2 contre 0,3 est équilibré (aucune erreur d'arrondi flottant)", () => {
    expect(calculateJournalEntryTotals([
      { debit: "0.1", credit: "" },
      { debit: "0.2", credit: "" },
      { debit: "", credit: "0.3" },
    ])).toMatchObject({ isBalanced: true, difference: 0, totalDebit: 0.3 });
  });
});
