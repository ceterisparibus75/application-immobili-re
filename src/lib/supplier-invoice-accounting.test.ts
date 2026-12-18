import { describe, expect, it } from "vitest";
import {
  buildSupplierInvoicePurchaseLines,
  computeSupplierInvoiceAmounts,
  SupplierInvoiceAccountingError,
} from "./supplier-invoice-accounting";

const base = {
  chargeAccountId: "acc-6",
  supplierAccountId: "acc-401",
  vatAccountId: "acc-44566" as string | null,
  isFixedAsset: false,
  vatFranchise: false,
  chargeLabel: "Réparation",
  supplierLabel: "Plomberie",
};

describe("computeSupplierInvoiceAmounts", () => {
  it("déduit le HT (120 − 20 = 100)", () => {
    expect(computeSupplierInvoiceAmounts({ amountTTC: 120, amountHT: null, amountVAT: 20 })).toEqual({ ht: 100, vat: 20, ttc: 120 });
  });
  it("déduit la TVA (120 − 100 = 20)", () => {
    expect(computeSupplierInvoiceAmounts({ amountTTC: 120, amountHT: 100 })).toEqual({ ht: 100, vat: 20, ttc: 120 });
  });
  it("sans HT ni TVA : facture sans TVA", () => {
    expect(computeSupplierInvoiceAmounts({ amountTTC: 120 })).toEqual({ ht: 120, vat: 0, ttc: 120 });
  });
  it("refuse HT + TVA ≠ TTC", () => {
    expect(() => computeSupplierInvoiceAmounts({ amountTTC: 120, amountHT: 120, amountVAT: 20 })).toThrow(SupplierInvoiceAccountingError);
  });
  it("refuse une TVA supérieure au TTC", () => {
    expect(() => computeSupplierInvoiceAmounts({ amountTTC: 120, amountVAT: 150 })).toThrow(/Montants incohérents/);
  });
});

describe("buildSupplierInvoicePurchaseLines", () => {
  const amounts = { ht: 100, vat: 20, ttc: 120 };

  it("charge HT + TVA déductible / fournisseur TTC", () => {
    expect(buildSupplierInvoicePurchaseLines({ ...base, amounts })).toEqual([
      { accountId: "acc-6", debit: 100, credit: 0, label: "Réparation" },
      { accountId: "acc-44566", debit: 20, credit: 0, label: "TVA déductible" },
      { accountId: "acc-401", debit: 0, credit: 120, label: "Plomberie" },
    ]);
  });

  it("assujetti sans compte de TVA : refus explicite", () => {
    expect(() => buildSupplierInvoicePurchaseLines({ ...base, amounts, vatAccountId: null })).toThrow(
      /Compte de TVA déductible 44566 introuvable/
    );
    expect(() =>
      buildSupplierInvoicePurchaseLines({ ...base, amounts, vatAccountId: null, isFixedAsset: true })
    ).toThrow(/44562/);
  });

  it("franchise en base : TVA incluse dans la charge", () => {
    expect(buildSupplierInvoicePurchaseLines({ ...base, amounts, vatAccountId: null, vatFranchise: true })).toEqual([
      { accountId: "acc-6", debit: 120, credit: 0, label: "Réparation" },
      { accountId: "acc-401", debit: 0, credit: 120, label: "Plomberie" },
    ]);
  });
});

describe("Relecture R1 — facture de TVA seule (HT 0)", () => {
  it("acceptée : aucune ligne de charge à 0, TVA 20 / fournisseur 20", () => {
    const lines = buildSupplierInvoicePurchaseLines({ ...base, amounts: { ht: 0, vat: 20, ttc: 20 } });
    expect(lines).toEqual([
      expect.objectContaining({ accountId: "acc-44566", debit: 20, credit: 0 }),
      expect.objectContaining({ accountId: "acc-401", debit: 0, credit: 20 }),
    ]);
  });
});
