import { describe, expect, it } from "vitest";
import { computeAccountSituation, formatEuro, formatVatRate, issueDateLabel } from "./invoice-pdf-format";

describe("computeAccountSituation", () => {
  it("avoir de 360 € sur un solde nul : solde de -360 € en faveur du locataire (plus de plafonnement à zéro)", () => {
    const s = computeAccountSituation({ isAvoir: true, totalTTC: -360, previousBalance: 0, payments: [] });
    expect(s.balance).toBe(-360);
    expect(s.displayAmount).toBe(360);
    expect(s.label).toBe("Solde en votre faveur");
    expect(s.showDueDate).toBe(false);
    expect(formatEuro(s.balance)).toBe("-360,00 €");
  });

  it("avoir stocké en positif : signe forcé", () => {
    expect(computeAccountSituation({ isAvoir: true, totalTTC: 360, previousBalance: 0, payments: [] }).balance).toBe(-360);
  });

  it("avoir inférieur au solde dû : nouveau solde positif, sans date d'échéance", () => {
    const s = computeAccountSituation({ isAvoir: true, totalTTC: -360, previousBalance: 500, payments: [] });
    expect(s.balance).toBe(140);
    expect(s.label).toBe("Nouveau solde");
    expect(s.showDueDate).toBe(false);
  });

  it("facture avec solde précédent créditeur supérieur : solde en faveur du locataire", () => {
    const s = computeAccountSituation({ isAvoir: false, totalTTC: 360, previousBalance: -500, payments: [] });
    expect(s.balance).toBe(-140);
    expect(s.displayAmount).toBe(140);
    expect(s.label).toBe("Solde en votre faveur");
    expect(s.showDueDate).toBe(false);
    expect(s.explanation).toContain("aucun paiement n'est attendu");
  });

  it("facture avec solde précédent créditeur inférieur : total à payer réduit, à l'échéance", () => {
    const s = computeAccountSituation({ isAvoir: false, totalTTC: 360, previousBalance: -100, payments: [] });
    expect(s.balance).toBe(260);
    expect(s.label).toBe("Total à payer au");
    expect(s.showDueDate).toBe(true);
  });

  it("facture : règlements déduits, trop-versé affiché en crédit", () => {
    expect(computeAccountSituation({ isAvoir: false, totalTTC: 1440, previousBalance: 180, payments: [{ amount: 100 }] }).balance).toBe(1520);
    const over = computeAccountSituation({ isAvoir: false, totalTTC: 100, previousBalance: 0, payments: [{ amount: 150 }] });
    expect(over.balance).toBe(-50);
    expect(over.label).toBe("Solde en votre faveur");
  });

  it("facture soldée : 0,00 € à payer (pas de « -0,00 € »)", () => {
    const s = computeAccountSituation({ isAvoir: false, totalTTC: 100.1, previousBalance: 0, payments: [{ amount: 100.1 }] });
    expect(s.label).toBe("Total à payer au");
    expect(formatEuro(s.balance)).toBe("0,00 €");
  });
});

describe("libellés et formats", () => {
  it("« Émise le » pour une facture, « Émis le » pour un avoir", () => {
    expect(issueDateLabel(false)).toBe("Émise le");
    expect(issueDateLabel(true)).toBe("Émis le");
  });

  it.each([
    [20, "20 %"],
    [10, "10 %"],
    [5.5, "5,5 %"],
    [2.1, "2,1 %"],
    [0, "0 %"],
  ])("taux de TVA %s → %s (virgule décimale)", (rate, expected) => {
    expect(formatVatRate(rate)).toBe(expected);
  });

  it("montants avec séparateur de milliers lisible par Helvetica", () => {
    expect(formatEuro(1234.5)).toBe("1 234,50 €");
  });
});
