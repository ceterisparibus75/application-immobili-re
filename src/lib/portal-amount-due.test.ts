import { describe, expect, it } from "vitest";
import { PORTAL_UNPAID_INVOICE_SELECT, portalAmountDue, portalUnpaidInvoiceWhere } from "./portal-amount-due";

const facture = (over: Record<string, unknown> = {}) => ({
  id: "f1",
  invoiceType: "APPEL_LOYER",
  status: "PARTIELLEMENT_PAYE",
  dueDate: new Date("2026-12-05"),
  totalTTC: 1000,
  isThirdPartyManaged: false,
  expectedNetAmount: null,
  payments: [{ amount: 300 }],
  creditNotes: [{ totalTTC: -200, status: "VALIDEE", invoiceType: "AVOIR" }],
  ...over,
});

describe("portail locataire — montant dû (A99)", () => {
  it("1 000 € facturés, 300 € payés, 200 € d'avoir : 500 € dus (et non 700 €)", () => {
    expect(portalAmountDue([facture()])).toEqual({ amountDue: 500, invoiceCount: 1, nextDueDate: new Date("2026-12-05") });
  });

  it("base locataire : TTC dû, jamais le net du mandataire", () => {
    const r = portalAmountDue([facture({ isThirdPartyManaged: true, expectedNetAmount: 900 })]);
    expect(r.amountDue).toBe(500);
  });

  it("une facture soldée par avoir ne compte ni dans le montant ni dans le nombre, ni dans la prochaine échéance", () => {
    const soldee = facture({ id: "f0", dueDate: new Date("2026-11-05"), payments: [{ amount: 800 }] });
    const r = portalAmountDue([soldee, facture({ id: "f2", creditNotes: [] })]);
    expect(r).toEqual({ amountDue: 700, invoiceCount: 1, nextDueDate: new Date("2026-12-05") });
  });

  it("filtre : règle unique, société et locataires de la session, dépôts inclus, litiges écartés, avoirs chargés", () => {
    const where = portalUnpaidInvoiceWhere("soc-1", ["t1"]);
    expect(where.societyId).toBe("soc-1");
    expect(where.tenantId).toEqual({ in: ["t1"] });
    expect(where.invoiceType).toEqual({ notIn: ["AVOIR", "QUITTANCE"] });
    expect((where.status as { in: string[] }).in).not.toContain("LITIGIEUX");
    expect((where.status as { in: string[] }).in).toContain("RELANCEE");
    expect(PORTAL_UNPAID_INVOICE_SELECT.creditNotes).toBeDefined();
  });
});
