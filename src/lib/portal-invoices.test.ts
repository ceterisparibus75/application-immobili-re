import { describe, expect, it } from "vitest";
import { portalAmountDue } from "./portal-amount-due";
import {
  buildPortalInvoiceRows,
  portalInvoiceRowsTotalDue,
  portalVisibleInvoiceWhere,
} from "./portal-invoices";

type Row = Parameters<typeof buildPortalInvoiceRows>[0][number];

const doc = (over: Partial<Row> & { id: string }): Row =>
  ({
    invoiceNumber: over.id.toUpperCase(),
    invoiceType: "APPEL_LOYER",
    status: "ENVOYEE",
    totalHT: 0,
    totalTTC: 1000,
    issueDate: new Date("2026-11-01"),
    dueDate: new Date("2026-11-05"),
    fileUrl: `invoices/soc-1/${over.id}.pdf`,
    isThirdPartyManaged: false,
    expectedNetAmount: null,
    payments: [],
    creditNotes: [],
    creditNoteFor: null,
    ...over,
  }) as Row;

// Compte du locataire : appel de loyer partiellement payé et réduit par un avoir,
// régularisation de charges de 900 €, refacturation, dépôt de garantie, facture en
// litige, facture soldée, avoir émis, quittance.
const ACCOUNT: Row[] = [
  doc({
    id: "appel-1",
    totalTTC: 1000,
    status: "PARTIELLEMENT_PAYE",
    payments: [{ amount: 300 }],
    creditNotes: [{ totalTTC: -200, status: "VALIDEE", invoiceType: "AVOIR" }],
  }),
  doc({ id: "regul-1", invoiceType: "REGULARISATION_CHARGES", totalTTC: 900, issueDate: new Date("2026-10-15") }),
  doc({ id: "refact-1", invoiceType: "REFACTURATION", totalTTC: 150, status: "EN_RETARD" }),
  doc({ id: "dg-1", invoiceType: "DEPOT_DE_GARANTIE", totalTTC: 2000, status: "VALIDEE", issueDate: new Date("2025-01-01") }),
  doc({ id: "litige-1", totalTTC: 500, status: "LITIGIEUX" }),
  doc({ id: "paye-1", totalTTC: 1000, status: "PAYE", payments: [{ amount: 1000 }] }),
  doc({
    id: "avoir-1",
    invoiceType: "AVOIR",
    totalTTC: -200,
    status: "VALIDEE",
    creditNoteFor: { invoiceNumber: "APPEL-1" },
  }),
  doc({ id: "qit-1", invoiceType: "QUITTANCE", totalTTC: 1000, status: "PAYE" }),
];

describe("portail — factures et avoirs (A219)", () => {
  it("chaque document compté dans le montant dû est listé avec son type, avoirs compris, quittances à part", () => {
    const rows = buildPortalInvoiceRows(ACCOUNT, []);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

    expect(byId["regul-1"]).toMatchObject({ typeLabel: "Régularisation de charges", remainingDue: 900, hasFile: true });
    expect(byId["appel-1"]).toMatchObject({ typeLabel: "Appel de loyer", remainingDue: 500 });
    expect(byId["refact-1"]).toMatchObject({ typeLabel: "Refacturation", remainingDue: 150 });
    expect(byId["dg-1"]).toMatchObject({ typeLabel: "Dépôt de garantie", remainingDue: 2000 });
    expect(byId["avoir-1"]).toMatchObject({ typeLabel: "Avoir", totalTTC: -200, remainingDue: 0, creditNoteForNumber: "APPEL-1" });
    expect(byId["litige-1"].remainingDue).toBe(0);
    expect(byId["paye-1"].remainingDue).toBe(0);
    expect(byId["qit-1"]).toBeUndefined();
  });

  it("cohérence : la somme des restes dus listés égale le montant dû affiché", () => {
    const rows = buildPortalInvoiceRows(ACCOUNT, []);
    const dashboard = portalAmountDue(
      ACCOUNT.filter((i) => !["AVOIR", "QUITTANCE"].includes(i.invoiceType)).map((i) => ({
        ...i,
        dueDate: i.dueDate as Date,
      })),
    );
    expect(dashboard.amountDue).toBe(3550);
    expect(portalInvoiceRowsTotalDue(rows)).toBe(dashboard.amountDue);
  });

  it("factures dues toutes listées même au-delà de l'historique plafonné, sans doublon", () => {
    const unpaid = [ACCOUNT[0], ACCOUNT[1]];
    const history = [ACCOUNT[0], ACCOUNT[5]];
    const rows = buildPortalInvoiceRows(unpaid, history);
    expect(rows.map((r) => r.id).sort()).toEqual(["appel-1", "paye-1", "regul-1"]);
    expect(portalInvoiceRowsTotalDue(rows)).toBe(1400);
  });

  it("prédicat de visibilité : société, locataires de la session, jamais de brouillon", () => {
    expect(portalVisibleInvoiceWhere("soc-1", ["t1"])).toEqual({
      societyId: "soc-1",
      tenantId: { in: ["t1"] },
      status: { not: "BROUILLON" },
    });
    expect(() => portalVisibleInvoiceWhere("", ["t1"])).toThrow();
  });
});
