import { describe, expect, it } from "vitest";
import {
  INVOICE_REVENUE_SELECT,
  REVENUE_INVOICE_TYPES,
  invoiceRevenueAmount,
  invoiceRevenueDate,
  invoiceRevenueWhere,
  isInvoiceInRevenueScope,
  sumInvoiceRevenue,
  type RevenueCandidate,
} from "./invoice-revenue-scope";
import { REPORT_REVENUE_INVOICE_TYPES } from "./reports/invoice-metrics";
import { isLeaseOccupyingAt } from "./reports/lease-scope";

const DEC = { from: new Date("2026-12-01T00:00:00"), to: new Date("2026-12-31T23:59:59.999") };
const inv = (over: Partial<RevenueCandidate>): RevenueCandidate => ({
  invoiceType: "APPEL_LOYER",
  status: "ENVOYEE",
  totalTTC: 1000,
  periodStart: new Date("2026-12-01T00:00:00"),
  issueDate: new Date("2026-11-25T00:00:00"),
  creditNoteFor: null,
  ...over,
});

describe("périmètre revenu — règle unique", () => {
  it("compte les factures de revenu émises, quel que soit le statut d'encaissement", () => {
    for (const status of ["VALIDEE", "ENVOYEE", "EN_ATTENTE", "EN_RETARD", "PARTIELLEMENT_PAYE", "RELANCEE", "LITIGIEUX", "PAYE", "IRRECOUVRABLE"]) {
      expect(invoiceRevenueAmount(inv({ status }), DEC)).toBe(1000);
    }
    for (const invoiceType of REVENUE_INVOICE_TYPES) {
      expect(isInvoiceInRevenueScope(inv({ invoiceType }), DEC)).toBe(true);
    }
  });

  it("écarte brouillons, factures annulées, quittances et dépôts de garantie", () => {
    expect(invoiceRevenueAmount(inv({ status: "BROUILLON" }), DEC)).toBe(0);
    expect(invoiceRevenueAmount(inv({ status: "ANNULEE" }), DEC)).toBe(0);
    expect(invoiceRevenueAmount(inv({ invoiceType: "QUITTANCE", status: "PAYE" }), DEC)).toBe(0);
    expect(invoiceRevenueAmount(inv({ invoiceType: "DEPOT_DE_GARANTIE" }), DEC)).toBe(0);
  });

  it("déduit les avoirs émis, libres ou rattachés à une facture de revenu émise", () => {
    expect(invoiceRevenueAmount(inv({ invoiceType: "AVOIR", status: "VALIDEE", totalTTC: -200 }), DEC)).toBe(-200);
    expect(invoiceRevenueAmount(inv({ invoiceType: "AVOIR", status: "PAYE", totalTTC: -200, creditNoteFor: { invoiceType: "APPEL_LOYER", status: "PAYE" } }), DEC)).toBe(-200);
    // Origine non chargée : le filtre en base a déjà contrôlé l'origine.
    expect(invoiceRevenueAmount(inv({ invoiceType: "AVOIR", totalTTC: -200, creditNoteFor: undefined }), DEC)).toBe(-200);
  });

  it("ne déduit pas un avoir brouillon, annulé, positif, ou rattaché à une facture annulée, une quittance ou un dépôt", () => {
    expect(invoiceRevenueAmount(inv({ invoiceType: "AVOIR", status: "BROUILLON", totalTTC: -200 }), DEC)).toBe(0);
    expect(invoiceRevenueAmount(inv({ invoiceType: "AVOIR", status: "ANNULEE", totalTTC: -200 }), DEC)).toBe(0);
    expect(invoiceRevenueAmount(inv({ invoiceType: "AVOIR", totalTTC: 200 }), DEC)).toBe(0);
    expect(invoiceRevenueAmount(inv({ invoiceType: "AVOIR", totalTTC: -200, creditNoteFor: { invoiceType: "APPEL_LOYER", status: "ANNULEE" } }), DEC)).toBe(0);
    expect(invoiceRevenueAmount(inv({ invoiceType: "AVOIR", totalTTC: -200, creditNoteFor: { invoiceType: "QUITTANCE", status: "PAYE" } }), DEC)).toBe(0);
    expect(invoiceRevenueAmount(inv({ invoiceType: "AVOIR", totalTTC: -200, creditNoteFor: { invoiceType: "DEPOT_DE_GARANTIE", status: "PAYE" } }), DEC)).toBe(0);
  });

  it("rattache à la période facturée, à défaut à la date d'émission, bornes inférieure et supérieure incluses", () => {
    expect(invoiceRevenueDate(inv({}))).toEqual(new Date("2026-12-01T00:00:00"));
    expect(invoiceRevenueDate(inv({ periodStart: null }))).toEqual(new Date("2026-11-25T00:00:00"));
    expect(invoiceRevenueDate(inv({ periodStart: null, issueDate: null }))).toBeNull();
    // Émise en novembre pour décembre : décembre.
    expect(isInvoiceInRevenueScope(inv({}), DEC)).toBe(true);
    // Sans période : date d'émission (novembre) → hors décembre.
    expect(isInvoiceInRevenueScope(inv({ periodStart: null }), DEC)).toBe(false);
    // Période future et période passée : hors période.
    expect(isInvoiceInRevenueScope(inv({ periodStart: new Date("2027-01-01T00:00:00") }), DEC)).toBe(false);
    expect(isInvoiceInRevenueScope(inv({ periodStart: new Date("2026-11-01T00:00:00") }), DEC)).toBe(false);
    // Bornes incluses.
    expect(isInvoiceInRevenueScope(inv({ periodStart: DEC.from }), DEC)).toBe(true);
    expect(isInvoiceInRevenueScope(inv({ periodStart: DEC.to }), DEC)).toBe(true);
    // Sans période demandée : toutes dates.
    expect(isInvoiceInRevenueScope(inv({ periodStart: new Date("2020-01-01") }))).toBe(true);
    expect(isInvoiceInRevenueScope(inv({ periodStart: null, issueDate: null }), DEC)).toBe(false);
  });

  it("revenus nets : scénario de l'audit (1 000 € payés + 300 € brouillon + 400 € annulés + 1 200 € du mois suivant + avoir 200 €)", () => {
    const rows = [
      inv({ status: "PAYE" }),
      inv({ totalTTC: 300, status: "BROUILLON" }),
      inv({ totalTTC: 400, status: "ANNULEE" }),
      inv({ totalTTC: 1200, periodStart: new Date("2027-01-01T00:00:00") }),
      inv({ invoiceType: "QUITTANCE", status: "PAYE" }),
      inv({ invoiceType: "AVOIR", status: "VALIDEE", totalTTC: -200.4 }),
    ];
    expect(sumInvoiceRevenue(rows, DEC)).toBe(799.6);
    expect(sumInvoiceRevenue([], DEC)).toBe(0);
  });

  it("filtre Prisma : société obligatoire, statuts émis, types de revenu ou avoir négatif, période bornée", () => {
    expect(() => invoiceRevenueWhere({ societyId: "" })).toThrow(/société obligatoire/);
    expect(() => invoiceRevenueWhere({ societyId: undefined as unknown as string })).toThrow(/société obligatoire/);
    expect(invoiceRevenueWhere({ societyId: [] }).societyId).toEqual({ in: [] });

    const where = invoiceRevenueWhere({ societyId: ["s1", "s2"], period: DEC });
    expect(where.societyId).toEqual({ in: ["s1", "s2"] });
    expect(where.status).toEqual({ notIn: ["BROUILLON", "ANNULEE"] });
    expect(where.AND).toEqual([
      {
        OR: [
          { invoiceType: { in: ["APPEL_LOYER", "REGULARISATION_CHARGES", "REFACTURATION"] } },
          {
            invoiceType: "AVOIR",
            totalTTC: { lt: 0 },
            OR: [
              { creditNoteForId: null },
              { creditNoteFor: { invoiceType: { in: ["APPEL_LOYER", "REGULARISATION_CHARGES", "REFACTURATION"] }, status: { notIn: ["BROUILLON", "ANNULEE"] } } },
            ],
          },
        ],
      },
      {
        OR: [
          { periodStart: { gte: DEC.from, lte: DEC.to } },
          { periodStart: null, issueDate: { gte: DEC.from, lte: DEC.to } },
        ],
      },
    ]);
    // Sans période : pas de filtre de date.
    expect(invoiceRevenueWhere({ societyId: "s1" }).AND).toHaveLength(1);
    expect(invoiceRevenueWhere({ societyId: "s1" }).societyId).toBe("s1");
  });

  it("charge les champs nécessaires et partage les types de revenu avec les rapports", () => {
    expect(Object.keys(INVOICE_REVENUE_SELECT).sort()).toEqual(["creditNoteFor", "invoiceType", "issueDate", "periodStart", "status", "totalTTC"]);
    expect(REPORT_REVENUE_INVOICE_TYPES).toBe(REVENUE_INVOICE_TYPES);
  });
});

describe("occupation d'un lot à une date de référence", () => {
  const ref = new Date("2026-12-15");
  it("bail en cours (même en tacite reconduction) : occupe ; pas encore commencé ou supprimé : non", () => {
    expect(isLeaseOccupyingAt({ status: "EN_COURS", startDate: "2020-01-01", endDate: "2025-01-01" }, ref)).toBe(true);
    expect(isLeaseOccupyingAt({ status: "RENOUVELE", startDate: "2020-01-01" }, ref)).toBe(true);
    expect(isLeaseOccupyingAt({ status: "CONTENTIEUX", startDate: "2020-01-01" }, ref)).toBe(true);
    expect(isLeaseOccupyingAt({ status: "EN_COURS", startDate: "2027-01-01" }, ref)).toBe(false);
    expect(isLeaseOccupyingAt({ status: "EN_COURS", startDate: "2020-01-01", deletedAt: "2026-01-01" }, ref)).toBe(false);
    expect(isLeaseOccupyingAt({ status: "EN_NEGOCIATION", startDate: "2020-01-01" }, ref)).toBe(false);
  });

  it("sortie du locataire : n'occupe plus après la date de sortie", () => {
    expect(isLeaseOccupyingAt({ status: "EN_COURS", startDate: "2020-01-01", exitDate: "2026-03-31" }, ref)).toBe(false);
    expect(isLeaseOccupyingAt({ status: "RESILIE", startDate: "2020-01-01", exitDate: "2026-03-31" }, ref)).toBe(false);
    expect(isLeaseOccupyingAt({ status: "RESILIE", startDate: "2020-01-01", exitDate: "2026-03-31" }, new Date("2025-12-31"))).toBe(true);
    expect(isLeaseOccupyingAt({ status: "RESILIE", startDate: "2020-01-01", endDate: "2027-01-01" }, ref)).toBe(true);
    expect(isLeaseOccupyingAt({ status: "RESILIE", startDate: "2020-01-01", endDate: null }, ref)).toBe(false);
  });
});
