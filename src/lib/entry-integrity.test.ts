import { describe, expect, it } from "vitest";

import { checkEntryIntegrity, entryIntegrityError, findNonCompliantEntries } from "./entry-integrity";

describe("checkEntryIntegrity — règle unique, centimes entiers (A294, A295)", () => {
  it("écriture équilibrée : aucun problème", () => {
    expect(checkEntryIntegrity([{ debit: 0.1, credit: 0 }, { debit: 0.2, credit: 0 }, { debit: 0, credit: 0.3 }]).problems).toEqual([]);
  });

  it("10,00 / 10,01 : déséquilibrée, écart 0,01 €", () => {
    const report = checkEntryIntegrity([{ debit: 10, credit: 0 }, { debit: 0, credit: 10.01 }]);
    expect(report.debitCents).toBe(1000);
    expect(report.creditCents).toBe(1001);
    expect(report.problems.join()).toMatch(/déséquilibrée.*écart 0,01 €/);
  });

  it("signale les lignes que le FEC refuse", () => {
    expect(checkEntryIntegrity([]).problems).toEqual(["écriture sans lignes"]);
    expect(checkEntryIntegrity([{ debit: 5, credit: 5 }]).problems).toContain("ligne portant un débit et un crédit");
    expect(checkEntryIntegrity([{ debit: 0, credit: 0 }, { debit: 5, credit: 0 }, { debit: 0, credit: 5 }]).problems).toContain("ligne sans montant");
    expect(checkEntryIntegrity([{ debit: -5, credit: 0 }, { debit: 0, credit: -5 }]).problems).toContain("montant négatif");
  });

  it("message de validation avec la pièce", () => {
    expect(entryIntegrityError([{ debit: 100, credit: 0 }, { debit: 0, credit: 105 }], "L'écriture FAC-1"))
      .toBe("L'écriture FAC-1 ne peut pas être validée : déséquilibrée (débit 100,00 €, crédit 105,00 €, écart 5,00 €).");
    expect(entryIntegrityError([{ debit: 1, credit: 0 }, { debit: 0, credit: 1 }])).toBeNull();
  });
});

describe("findNonCompliantEntries — écriture par écriture", () => {
  it("deux écritures qui se compensent sont signalées toutes les deux ; une écriture sans ligne aussi", () => {
    const issues = findNonCompliantEntries(["vide"], [
      { journalEntryId: "a", debit: 100, credit: 0 },
      { journalEntryId: "a", debit: 0, credit: 105 },
      { journalEntryId: "b", debit: 205, credit: 0 },
      { journalEntryId: "b", debit: 0, credit: 200 },
      { journalEntryId: "c", debit: 50, credit: 0 },
      { journalEntryId: "c", debit: 0, credit: 50 },
    ]);
    expect(issues.map((issue) => issue.entryId).sort()).toEqual(["a", "b", "vide"]);
  });
});

describe("règle unique avec assertBalancedEntry (création)", () => {
  it("une ligne débit + crédit ou sans montant est refusée aussi à la création", async () => {
    const { assertBalancedEntry } = await import("./journal-balance");
    expect(() => assertBalancedEntry([{ debit: 5, credit: 5 }, { debit: 0, credit: 0.01 }, { debit: 0.01, credit: 0 }]))
      .toThrow("Écriture refusée : la ligne 1 porte à la fois un débit et un crédit.");
    expect(() => assertBalancedEntry([{ debit: 0, credit: 0 }, { debit: 5, credit: 0 }, { debit: 0, credit: 5 }]))
      .toThrow("Écriture refusée : la ligne 1 n'a pas de montant.");
    expect(() => assertBalancedEntry([{ debit: 5, credit: 0 }, { debit: 0, credit: 5 }])).not.toThrow();
  });
});
