import { describe, expect, it } from "vitest";

import { signedBalance, sumCents, toCents } from "@/lib/money-cents";
import { applyRunningBalance, summarizeStatement } from "@/lib/tenant-statement-movements";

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

describe("toCents : arrondi symétrique d'un demi-centime (règle A287)", () => {
  it("10,125 € et −10,125 € s'arrondissent loin de zéro", () => {
    expect(toCents(10.125)).toBe(1013);
    expect(toCents(-10.125)).toBe(-1013);
    expect(toCents(10.375)).toBe(1038);
    expect(toCents(-10.375)).toBe(-1038);
    expect(Object.is(toCents(-0.001), 0)).toBe(true);
  });

  it("facture de 100 € et paiement de 10,125 € : même solde par le calcul signé et par le relevé", () => {
    expect(signedBalance([100, -10.125])).toBe(89.87);
    const rows = applyRunningBalance([
      { type: "debit" as const, amount: 100 },
      { type: "credit" as const, amount: 10.125 },
    ]);
    expect(rows.at(-1)!.balance).toBe(89.87);
  });
});

describe("summarizeStatement : totaux en centimes", () => {
  it("total débit − total crédit = solde, même avec des montants à trois décimales", () => {
    const movements = applyRunningBalance([
      ...Array.from({ length: 5 }, () => ({ date: "2026-01-01", label: "Loyer", kind: "invoice" as const, type: "debit" as const, amount: 929.028 })),
      { date: "2026-02-01", label: "Virement", kind: "payment" as const, type: "credit" as const, amount: 1000.004 },
    ]);
    const summary = summarizeStatement(movements);
    expect(summary.totalDebit).toBe(4645.15);
    expect(summary.totalCredit).toBe(1000);
    expect(toCents(summary.totalDebit) - toCents(summary.totalCredit)).toBe(toCents(summary.balance));
  });
});
