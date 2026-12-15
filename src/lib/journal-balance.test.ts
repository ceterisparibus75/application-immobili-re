import { describe, expect, it } from "vitest";
import { assertBalancedEntry, balancedLines, isBalancedEntry, JournalBalanceError } from "./journal-balance";

describe("assertBalancedEntry", () => {
  it("accepte une écriture équilibrée au centime", () => {
    expect(() =>
      assertBalancedEntry([
        { debit: 100, credit: 0 },
        { debit: 20, credit: 0 },
        { debit: 0, credit: 120 },
      ])
    ).not.toThrow();
  });

  it("tolère l'arrondi binaire (0,1 + 0,2 = 0,3)", () => {
    expect(isBalancedEntry([{ debit: 0.1 }, { debit: 0.2 }, { credit: 0.3 }])).toBe(true);
  });

  it("refuse débit 100 / crédit 120 (A41, compte de TVA absent)", () => {
    expect(() => assertBalancedEntry([{ debit: 100, credit: 0 }, { debit: 0, credit: 120 }])).toThrow(
      "Écriture refusée : elle n'est pas équilibrée (débit 100,00 €, crédit 120,00 €, écart 20,00 €)."
    );
  });

  it("refuse débit 140 / crédit 120 (A41, HT non renseigné)", () => {
    expect(isBalancedEntry([{ debit: 120 }, { debit: 20 }, { credit: 120 }])).toBe(false);
  });

  it("refuse un écart d'un centime", () => {
    expect(isBalancedEntry([{ debit: 100.01 }, { credit: 100 }])).toBe(false);
  });

  it("refuse moins de deux lignes", () => {
    expect(() => assertBalancedEntry([{ debit: 0, credit: 0 }])).toThrow(/au moins deux lignes/);
    expect(() => assertBalancedEntry([])).toThrow(JournalBalanceError);
  });

  it("refuse un montant négatif", () => {
    expect(() => assertBalancedEntry([{ debit: -50 }, { credit: -50 }])).toThrow(/ligne 1 est négatif/);
  });

  it("refuse NaN et l'infini", () => {
    expect(() => assertBalancedEntry([{ debit: Number.NaN }, { credit: 0 }])).toThrow(/n'est pas un montant valide/);
    expect(() => assertBalancedEntry([{ debit: 10 }, { credit: Number.POSITIVE_INFINITY }])).toThrow(
      /crédit de la ligne 2/
    );
  });

  it("refuse une écriture dont tous les montants sont nuls", () => {
    expect(() => assertBalancedEntry([{ debit: 0, credit: 0 }, { debit: null, credit: undefined }])).toThrow(
      /tous les montants sont nuls/
    );
  });

  it("balancedLines renvoie les lignes contrôlées", () => {
    const lines = [{ accountId: "a", debit: 10, credit: 0 }, { accountId: "b", debit: 0, credit: 10 }];
    expect(balancedLines(lines)).toBe(lines);
  });
});
