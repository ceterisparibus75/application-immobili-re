import React from "react";
import { renderToBuffer, type DocumentProps } from "@react-pdf/renderer";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { InvoicePdf, type InvoicePdfData } from "./invoice-pdf";

function invoicePdfData(overrides: Partial<InvoicePdfData> = {}): InvoicePdfData {
  return {
    invoiceNumber: "FAC-2026-0999",
    invoiceType: "APPEL_LOYER",
    issueDate: "2026-04-26T00:00:00.000Z",
    dueDate: "2026-05-01T00:00:00.000Z",
    periodStart: "2026-05-01T00:00:00.000Z",
    periodEnd: "2026-05-31T00:00:00.000Z",
    totalHT: 1200,
    totalVAT: 240,
    totalTTC: 1440,
    previousBalance: 180,
    isAvoir: false,
    society: {
      name: "SCI Atlas",
      addressLine1: "1 rue de Paris",
      postalCode: "75001",
      city: "Paris",
      country: "France",
      phone: "0102030405",
      siret: "12345678901234",
      vatNumber: "FR12123456789",
      legalForm: "SCI",
      shareCapital: 10000,
      bankName: "Banque Test",
      vatRegime: "NORMAL",
      legalMentions: "Mention contractuelle de test",
      signatoryName: "Maxime Langet",
      logoSignedUrl: null,
      iban: "FR7612345678901234567890185",
      bic: "TESTFRPPXXX",
      email: "contact@sci-atlas.test",
    },
    tenant: {
      name: "Locataire Exemple SAS",
      address: "10 avenue du Bail, 75002 Paris",
      email: "locataire@example.test",
    },
    lotLabel: "Lot A1 - 1 rue de Paris, 75001 Paris",
    lines: [
      { label: "Loyer mai 2026", lotNumber: "A1", totalHT: 1000, vatRate: 20, totalTTC: 1200 },
      { label: "Provision sur charges", lotNumber: "A1", totalHT: 200, vatRate: 20, totalTTC: 240 },
    ],
    payments: [{ paidAt: "2026-04-20T00:00:00.000Z", method: "Virement", amount: 100 }],
    creditNoteForNumber: null,
    ...overrides,
  };
}

describe("InvoicePdf rendu end-to-end", () => {
  it("produit un vrai PDF exploitable pour une facture métier complète", async () => {
    const buffer = await renderToBuffer(
      React.createElement(InvoicePdf, { data: invoicePdfData() }) as ReactElement<DocumentProps>
    );

    expect(buffer.subarray(0, 5).toString("utf-8")).toBe("%PDF-");
    expect(buffer.length).toBeGreaterThan(2_000);
    expect(buffer.includes(Buffer.from("%%EOF"))).toBe(true);
  }, 20_000);

  it("rend aussi un avoir sans société ni paiement", async () => {
    const buffer = await renderToBuffer(
      React.createElement(InvoicePdf, {
        data: invoicePdfData({
          invoiceNumber: "AV-2026-0001",
          invoiceType: "AVOIR",
          totalHT: -100,
          totalVAT: -20,
          totalTTC: -120,
          previousBalance: 0,
          isAvoir: true,
          society: null,
          payments: [],
          creditNoteForNumber: "FAC-2026-0001",
        }),
      }) as ReactElement<DocumentProps>
    );

    expect(buffer.subarray(0, 5).toString("utf-8")).toBe("%PDF-");
    expect(buffer.length).toBeGreaterThan(1_500);
  }, 20_000);

  it("rend un avoir, une facture avec crédit et une quittance", async () => {
    for (const data of [
      invoicePdfData({ invoiceType: "AVOIR", isAvoir: true, totalHT: -300, totalVAT: -60, totalTTC: -360, previousBalance: 0, payments: [] }),
      invoicePdfData({ previousBalance: -2000, payments: [] }),
      invoicePdfData({ invoiceType: "QUITTANCE", previousBalance: 0 }),
    ]) {
      const buffer = await renderToBuffer(React.createElement(InvoicePdf, { data }) as ReactElement<DocumentProps>);
      expect(buffer.subarray(0, 5).toString("utf-8")).toBe("%PDF-");
    }
  }, 20_000);

  it("rend les mentions de la réforme (SIREN, exonération, débits, facture d'origine)", async () => {
    const buffer = await renderToBuffer(
      React.createElement(InvoicePdf, {
        data: invoicePdfData({
          invoiceType: "AVOIR",
          isAvoir: true,
          leaseType: "COMMERCIAL",
          tenant: { name: "Locataire SAS", address: null, email: null, siren: "123456789" },
          lines: [{ label: "Loyer", lotNumber: "A1", totalHT: 100, vatRate: 0, totalTTC: 100 }],
          creditNoteForNumber: "FAC-2026-0001",
          creditNoteForDate: "2026-10-01T12:00:00.000Z",
          vatOnDebits: true,
        }),
      }) as ReactElement<DocumentProps>
    );

    expect(buffer.subarray(0, 5).toString("utf-8")).toBe("%PDF-");
  }, 20_000);
});
