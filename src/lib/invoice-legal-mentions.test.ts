import { describe, expect, it } from "vitest";
import {
  buildInvoiceLegalMentions,
  CATEGORIE_OPERATION_SERVICES,
  MENTION_TVA_DEBITS,
  type InvoiceLegalMentionsInput,
} from "./invoice-legal-mentions";
import { resolveVatExemption } from "./vat-exemption";
import { shouldPrintLatePaymentPenalties } from "./late-payment-mentions";

function input(overrides: Partial<InvoiceLegalMentionsInput> = {}): InvoiceLegalMentionsInput {
  return {
    invoiceType: "APPEL_LOYER",
    isAvoir: false,
    leaseType: "COMMERCIAL",
    society: { vatRegime: "TVA" },
    tenant: { siren: "123456789" },
    lines: [{ vatRate: 20 }],
    ...overrides,
  };
}

describe("buildInvoiceLegalMentions", () => {
  it("facture taxée à un professionnel : SIREN et catégorie, sans motif d'exonération", () => {
    const m = buildInvoiceLegalMentions(input());
    expect(m.buyerSiren).toBe("123456789");
    expect(m.operationCategory).toBe(CATEGORIE_OPERATION_SERVICES);
    expect(m.exemption).toBeNull();
    expect(m.vatOnDebits).toBeNull();
    expect(m.originInvoice).toBeNull();
  });

  it("locataire particulier : pas de SIREN imprimé", () => {
    expect(buildInvoiceLegalMentions(input({ tenant: { siren: null } })).buyerSiren).toBeNull();
  });

  it.each([
    ["COMMERCIAL", "article 261 D 2° du CGI"],
    ["HABITATION", "article 261 D 2° du CGI"],
    ["MEUBLE", "article 261 D 4° du CGI"],
    ["RURAL", "article 261 D 1° du CGI"],
    ["EMPHYTEOTIQUE", "article 261 D 1° bis du CGI"],
  ])("loyer à 0 %% (bail %s) : motif identique au BT-120 du XML", (leaseType, ref) => {
    const m = buildInvoiceLegalMentions(input({ leaseType, lines: [{ vatRate: 0 }] }));
    const xml = resolveVatExemption({ vatRegime: "TVA", invoiceType: "APPEL_LOYER", leaseType }).text;
    expect(m.exemption).toBe(xml);
    expect(m.exemption).toContain(ref);
  });

  it("facture mixte : motif limité aux lignes à 0 %", () => {
    const m = buildInvoiceLegalMentions(input({ lines: [{ vatRate: 20 }, { vatRate: 0 }] }));
    expect(m.exemption).toMatch(/^Lignes à 0 % : Exonération de TVA, article 261 D 2° du CGI/);
  });

  it("franchise en base : pas de doublon avec la mention 293 B déjà imprimée", () => {
    const m = buildInvoiceLegalMentions(input({ society: { vatRegime: "FRANCHISE" }, lines: [{ vatRate: 0 }] }));
    expect(m.exemption).toBeNull();
  });

  it("option TVA sur les débits : imprimée seulement si la donnée existe et qu'une ligne est taxée", () => {
    expect(buildInvoiceLegalMentions(input({ vatOnDebits: true })).vatOnDebits).toBe(MENTION_TVA_DEBITS);
    expect(buildInvoiceLegalMentions(input({ vatOnDebits: null })).vatOnDebits).toBeNull();
    expect(buildInvoiceLegalMentions(input({ vatOnDebits: true, lines: [{ vatRate: 0 }] })).vatOnDebits).toBeNull();
  });

  it("avoir : numéro et date de la facture d'origine", () => {
    const m = buildInvoiceLegalMentions(
      input({
        invoiceType: "AVOIR",
        isAvoir: true,
        creditNoteForNumber: "FAC-2026-0042",
        creditNoteForDate: "2026-10-01T12:00:00.000Z",
      })
    );
    expect(m.originInvoice).toBe("Avoir se rapportant à la facture n° FAC-2026-0042 du 01/10/2026");
    expect(m.operationCategory).toBe(CATEGORIE_OPERATION_SERVICES);
  });

  it("avoir sans date connue : numéro seul", () => {
    const m = buildInvoiceLegalMentions(input({ invoiceType: "AVOIR", isAvoir: true, creditNoteForNumber: "FAC-1" }));
    expect(m.originInvoice).toBe("Avoir se rapportant à la facture n° FAC-1");
  });

  it("quittance : aucune mention", () => {
    const m = buildInvoiceLegalMentions(
      input({ invoiceType: "QUITTANCE", lines: [{ vatRate: 0 }], vatOnDebits: true, creditNoteForNumber: "X" })
    );
    expect(m).toEqual({ buyerSiren: null, operationCategory: null, vatOnDebits: null, exemption: null, originInvoice: null });
  });

  it("dépôt de garantie : pas de catégorie d'opération, motif hors champ", () => {
    const m = buildInvoiceLegalMentions(input({ invoiceType: "DEPOT_DE_GARANTIE", lines: [{ vatRate: 0 }] }));
    expect(m.operationCategory).toBeNull();
    expect(m.exemption).toContain("hors du champ");
  });

  it("bail d'habitation : toujours sans pénalités L.441-10 ni indemnité de 40 €", () => {
    const data = input({ leaseType: "HABITATION", lines: [{ vatRate: 0 }] });
    expect(buildInvoiceLegalMentions(data).exemption).toContain("261 D 2°");
    expect(shouldPrintLatePaymentPenalties(data)).toBe(false);
  });
});
