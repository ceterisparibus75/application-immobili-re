import { describe, expect, it } from "vitest";
import { computeAccountSituation, formatEuro, formatQuantity, formatVatRate, issueDateLabel, lineQuantityAndUnitPrice, vatBreakdown } from "./invoice-pdf-format";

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


describe("mentions par ligne et par taux (art. 242 nonies A, I-8° et 11° ann. II CGI)", () => {
  it("ventile le total HT et la taxe par taux, du plus élevé au plus bas", () => {
    expect(
      vatBreakdown([
        { vatRate: 20, totalHT: 2200, totalTTC: 2640 },
        { vatRate: 0, totalHT: 150, totalTTC: 150 },
        { vatRate: 20, totalHT: 300, totalTTC: 360 },
        { vatRate: 5.5, totalHT: 100, totalTTC: 105.5 },
      ]),
    ).toEqual([
      { rate: 20, baseHT: 2500, vat: 500 },
      { rate: 5.5, baseHT: 100, vat: 5.5 },
      { rate: 0, baseHT: 150, vat: 0 },
    ]);
  });

  it("ventile un avoir en négatif", () => {
    expect(vatBreakdown([{ vatRate: 20, totalHT: -300, totalTTC: -360 }])).toEqual([{ rate: 20, baseHT: -300, vat: -60 }]);
  });

  it("reprend quantité et prix unitaire, et à défaut quantité 1 au prix du total HT", () => {
    expect(lineQuantityAndUnitPrice({ quantity: 3, unitPrice: 50, totalHT: 150 })).toEqual({ quantity: 3, unitPrice: 50 });
    expect(lineQuantityAndUnitPrice({ totalHT: 850 })).toEqual({ quantity: 1, unitPrice: 850 });
    expect(lineQuantityAndUnitPrice({ quantity: 0, unitPrice: null, totalHT: 120 })).toEqual({ quantity: 1, unitPrice: 120 });
  });

  it("affiche les quantités à la française", () => {
    expect(formatQuantity(1)).toBe("1");
    expect(formatQuantity(1.5)).toBe("1,5");
  });
});

it("une quittance de 1 000 € soldée par 800 € et un avoir ne recrée pas une dette de 200 €", () => {
  const receipt = { invoiceType: "QUITTANCE", isAvoir: false, totalTTC: 1000, previousBalance: 0, payments: [{ amount: 800 }] };
  const result = computeAccountSituation(receipt);
  expect(result.balance).toBe(0);
  expect(result.showDueDate).toBe(false);
});
