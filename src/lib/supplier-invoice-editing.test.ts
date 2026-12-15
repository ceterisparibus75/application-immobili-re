import { describe, expect, it } from "vitest";
import { isSupplierInvoiceFinanciallyEditable, lockedFieldChanges } from "./supplier-invoice-editing";

describe("champs financiers verrouillés", () => {
  it("seules les factures en attente ou rejetées sont modifiables", () => {
    expect(isSupplierInvoiceFinanciallyEditable("PENDING_REVIEW")).toBe(true);
    expect(isSupplierInvoiceFinanciallyEditable("REJECTED")).toBe(true);
    expect(isSupplierInvoiceFinanciallyEditable("VALIDATED")).toBe(false);
    expect(isSupplierInvoiceFinanciallyEditable("PAID")).toBe(false);
    expect(isSupplierInvoiceFinanciallyEditable("ARCHIVED")).toBe(false);
  });

  it("ne signale que les modifications réelles", () => {
    const existing = { amountTTC: 120, invoiceDate: new Date("2026-03-10T00:00:00Z"), supplierName: "A", buildingId: null };
    expect(lockedFieldChanges(existing, { amountTTC: 120, invoiceDate: "2026-03-10", supplierName: "A" })).toEqual([]);
    expect(lockedFieldChanges(existing, { amountTTC: 240 })).toEqual(["amountTTC"]);
    expect(lockedFieldChanges(existing, { buildingId: "b-1", supplierName: "B" })).toEqual(["supplierName", "buildingId"]);
  });
});
