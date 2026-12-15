import { describe, expect, it } from "vitest";
import { findOverlappingVatLiquidation, parseVatLiquidationReference } from "./vat-liquidation-periods";
import { isVatDocumentInvoice, signedCustomerInvoiceVat } from "./vat-documents";

describe("findOverlappingVatLiquidation", () => {
  const january = "vat-liquidation:2026-01-01:2026-01-31";

  it("détecte janvier dans le 1er trimestre", () => {
    expect(findOverlappingVatLiquidation({ dateFrom: "2026-01-01", dateTo: "2026-03-31" }, [january])?.label).toBe(
      "du 01/01/2026 au 31/01/2026"
    );
  });

  it("bornes incluses : un jour commun suffit", () => {
    expect(findOverlappingVatLiquidation({ dateFrom: "2026-01-31", dateTo: "2026-02-28" }, [january])).not.toBeNull();
  });

  it("février après janvier ne chevauche pas", () => {
    expect(findOverlappingVatLiquidation({ dateFrom: "2026-02-01", dateTo: "2026-02-28" }, [january])).toBeNull();
  });

  it("une liquidation sans borne couvre tout", () => {
    expect(findOverlappingVatLiquidation({ dateFrom: "2030-01-01", dateTo: "2030-01-31" }, ["vat-liquidation:start:end"])?.label).toBe(
      "sans borne de dates"
    );
    expect(findOverlappingVatLiquidation({}, [january])).not.toBeNull();
  });

  it("lit une référence avec heure ISO", () => {
    const period = parseVatLiquidationReference("vat-liquidation:2026-01-01T00:00:00.000Z:2026-01-31T00:00:00.000Z");
    expect(period?.label).toBe("du 01/01/2026 au 31/01/2026");
  });

  it("référence illisible : refus prudent", () => {
    expect(findOverlappingVatLiquidation({ dateFrom: "2026-05-01", dateTo: "2026-05-31" }, ["vat-liquidation:???"])).not.toBeNull();
  });
});

describe("documents de TVA", () => {
  it("une quittance ne porte pas de TVA, un avoir se déduit", () => {
    expect(isVatDocumentInvoice("QUITTANCE")).toBe(false);
    expect(isVatDocumentInvoice("APPEL_LOYER")).toBe(true);
    expect(signedCustomerInvoiceVat({ invoiceType: "QUITTANCE", totalVAT: 200 })).toBe(0);
    expect(signedCustomerInvoiceVat({ invoiceType: "AVOIR", totalVAT: 50, totalTTC: 300 })).toBe(-50);
    expect(signedCustomerInvoiceVat({ invoiceType: "FACTURE", totalVAT: -50, totalTTC: -300 })).toBe(-50);
  });
});
