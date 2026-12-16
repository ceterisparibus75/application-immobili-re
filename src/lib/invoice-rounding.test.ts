import { describe, expect, it } from "vitest";
import { hasSubCentFraction, invoiceTotalsFromLines, roundCents, roundInvoiceLine, roundInvoiceLines } from "./invoice-rounding";

/** Prorata de l'audit A287 : 1 000 € HT × 24/31 j., TVA 20 %. */
const PRORATA_HT = (1000 * 24) / 31; // 774,1935…

describe("règle unique d'arrondi au centime (A287)", () => {
  it("arrondit au plus proche, moitié loin de zéro, symétrique pour les négatifs", () => {
    expect(roundCents(154.838)).toBe(154.84);
    expect(roundCents(1.005)).toBe(1.01);
    expect(roundCents(-1.005)).toBe(-1.01);
    expect(roundCents(2.675)).toBe(2.68);
    expect(roundCents(-0.004)).toBe(0);
    expect(Object.is(roundCents(-0.004), -0)).toBe(false);
  });

  it("ligne : HT arrondi, TVA sur le HT arrondi, TTC = HT + TVA (774,19 / 154,84 / 929,03)", () => {
    const line = roundInvoiceLine({ label: "Loyer", quantity: 1, unitPrice: PRORATA_HT, vatRate: 20, totalHT: PRORATA_HT, totalVAT: PRORATA_HT * 0.2, totalTTC: PRORATA_HT * 1.2 });
    expect(line).toMatchObject({ totalHT: 774.19, totalVAT: 154.84, totalTTC: 929.03, unitPrice: 774.19 });
  });

  it("le prix unitaire d'une quantité différente de 1 est conservé tel que saisi", () => {
    const line = roundInvoiceLine({ quantity: 3, unitPrice: 0.1234, vatRate: 20, totalHT: 3 * 0.1234 });
    expect(line).toMatchObject({ unitPrice: 0.1234, totalHT: 0.37, totalVAT: 0.07, totalTTC: 0.44 });
  });

  it("avoir : opposé exact de la ligne", () => {
    const line = roundInvoiceLine({ quantity: 1, unitPrice: -PRORATA_HT, vatRate: 20, totalHT: -PRORATA_HT });
    expect(line).toMatchObject({ totalHT: -774.19, totalVAT: -154.84, totalTTC: -929.03 });
  });

  it("agrégat de cinq pièces identiques : 4 645,15 € TTC, égal à cinq règlements de 929,03 €", () => {
    const pieces = Array.from({ length: 5 }, () =>
      roundInvoiceLines([{ quantity: 1, unitPrice: PRORATA_HT, vatRate: 20, totalHT: PRORATA_HT }]).totals,
    );
    for (const p of pieces) expect(p).toEqual({ totalHT: 774.19, totalVAT: 154.84, totalTTC: 929.03 });
    const aggregate = invoiceTotalsFromLines(pieces);
    expect(aggregate.totalTTC).toBe(4645.15);
    expect(aggregate.totalTTC).toBe(roundCents(5 * 929.03));
    // Ancien défaut : TTC persisté 929,028 € (774,19 + 154,838) ; cinq pièces additionnées brutes = 4 645,14 €.
    expect(roundCents(5 * (774.19 + 154.838))).toBe(4645.14);
  });

  it("totaux de la pièce = somme des lignes arrondies, jamais un arrondi du total brut", () => {
    const { lines, totals } = roundInvoiceLines([
      { quantity: 1, unitPrice: 10.004, vatRate: 20, totalHT: 10.004 },
      { quantity: 1, unitPrice: 10.004, vatRate: 20, totalHT: 10.004 },
    ]);
    expect(lines.map((l) => l.totalHT)).toEqual([10, 10]);
    expect(totals).toEqual({ totalHT: 20, totalVAT: 4, totalTTC: 24 });
    for (const v of Object.values(totals)) expect(hasSubCentFraction(v)).toBe(false);
  });

  it("détecte une fraction de centime", () => {
    expect(hasSubCentFraction(929.028)).toBe(true);
    expect(hasSubCentFraction(929.03)).toBe(false);
    expect(hasSubCentFraction(0.1 + 0.2)).toBe(false);
  });
});
