import { describe, expect, it } from "vitest";

import { signedBalance, sumCents, toCents } from "@/lib/money-cents";

describe("signedBalance : règle unique des soldes (« Centimes partout »)", () => {
  it("arrondit chaque montant au centime avant l'addition", () => {
    // Cinq factures historiques de 929,028 € : 929,03 € chacune.
    expect(signedBalance([929.028, 929.028, 929.028, 929.028, 929.028])).toBe(4645.15);
    expect(sumCents([929.028])).toBe(92903);
  });

  it("ne dépend pas de l'ordre des additions", () => {
    const amounts = [0.1, 0.2, -0.3, 912.405, -102.71, 33.335];
    const reversed = [...amounts].reverse();
    expect(signedBalance(amounts)).toBe(signedBalance(reversed));
    expect(Number.isInteger(toCents(signedBalance(amounts)))).toBe(true);
  });

  it("donne le même résultat que l'ancienne addition pour des montants au centime", () => {
    const amounts = [1000, -800, -200.5, 12.34, -0.01];
    const legacy = Math.round(amounts.reduce((s, a) => s + a, 0) * 100) / 100;
    expect(signedBalance(amounts)).toBe(legacy);
  });
});
