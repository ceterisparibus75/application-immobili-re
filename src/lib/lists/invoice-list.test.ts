// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildInvoiceListOrderBy, buildInvoiceListWhere, parseInvoiceListQuery } from "./invoice-list";

const SOCIETY = "soc_1";

describe("parseInvoiceListQuery", () => {
  it("tri par défaut : échéance la plus récente d'abord", () => {
    const q = parseInvoiceListQuery({});
    expect(q.sort).toBe("echeance");
    expect(q.order).toBe("desc");
  });

  it("filtres valides et invalides", () => {
    const q = parseInvoiceListQuery({ statut: "PAYE", type: "AVOIR", immeuble: "clb1", du: "2024-01-01", au: "2024-12-31" });
    expect(q.filters).toEqual({ statut: "PAYE", type: "AVOIR", immeuble: "clb1", du: "2024-01-01", au: "2024-12-31" });
    expect(parseInvoiceListQuery({ statut: "PAYEE", type: "x", tri: "societyId" }).filters).toEqual({});
    expect(parseInvoiceListQuery({ tri: "societyId" }).sort).toBe("echeance");
  });
});

describe("buildInvoiceListWhere", () => {
  it("filtre société toujours en tête, critères sous AND", () => {
    const where = buildInvoiceListWhere(SOCIETY, "factures", parseInvoiceListQuery({ q: "dupont" }));
    expect(where.societyId).toBe(SOCIETY);
    expect(Array.isArray(where.AND)).toBe(true);
    expect(Object.keys(where).sort()).toEqual(["AND", "societyId"]);
  });

  it("aucun paramètre d'URL ne peut remplacer la société", () => {
    const where = buildInvoiceListWhere(
      SOCIETY,
      "factures",
      parseInvoiceListQuery({ societyId: "autre", q: "x", immeuble: "autre-immeuble", statut: "PAYE" }),
    );
    expect(where.societyId).toBe(SOCIETY);
    expect(JSON.stringify(where.AND)).not.toContain('"societyId"');
  });

  it("refuse une société vide", () => {
    expect(() => buildInvoiceListWhere("", "factures", parseInvoiceListQuery({}))).toThrow();
  });

  it("registre des factures : brouillons et quittances exclus", () => {
    const where = buildInvoiceListWhere(SOCIETY, "factures", parseInvoiceListQuery({}));
    expect(where.AND).toEqual([{ status: { not: "BROUILLON" } }, { invoiceType: { not: "QUITTANCE" } }]);
  });

  it("registre des quittances : type QUITTANCE seul, filtre type ignoré", () => {
    const where = buildInvoiceListWhere(SOCIETY, "quittances", parseInvoiceListQuery({ type: "AVOIR" }));
    expect(where.AND).toEqual([{ status: { not: "BROUILLON" } }, { invoiceType: "QUITTANCE" }]);
  });

  it("statut, type, immeuble (direct ou via le lot) et période d'échéance", () => {
    const where = buildInvoiceListWhere(
      SOCIETY,
      "factures",
      parseInvoiceListQuery({ statut: "PAYE", type: "APPEL_LOYER", immeuble: "b1", du: "2024-01-01", au: "2024-03-31" }),
    );
    expect(where.AND).toEqual(
      expect.arrayContaining([
        { status: "PAYE" },
        { invoiceType: "APPEL_LOYER" },
        { OR: [{ buildingId: "b1" }, { lease: { is: { lot: { is: { buildingId: "b1" } } } } }] },
        { dueDate: { gte: new Date("2024-01-01T00:00:00.000Z"), lte: new Date("2024-03-31T23:59:59.999Z") } },
      ]),
    );
  });

  it("recherche : locataire sans filtre d'activité (locataire parti trouvable), numéro, lot, immeuble", () => {
    const where = buildInvoiceListWhere(SOCIETY, "factures", parseInvoiceListQuery({ q: "dupont" }));
    const and = where.AND as { OR?: unknown[] }[];
    const search = and.find((c) => c.OR && JSON.stringify(c).includes("dupont"));
    const text = JSON.stringify(search);
    expect(text).toContain("invoiceNumber");
    expect(text).toContain("lastName");
    expect(text).toContain("companyName");
    expect(text).toContain('"number"');
    expect(text).toContain('"name"');
    expect(text).not.toContain("isActive");
    expect(text).not.toContain("deletedAt");
    expect(text).not.toContain("totalTTC");
  });

  it("recherche d'un montant : total TTC ou HT au centime", () => {
    const where = buildInvoiceListWhere(SOCIETY, "factures", parseInvoiceListQuery({ q: "1250,50" }));
    const text = JSON.stringify(where.AND);
    expect(text).toContain('"totalTTC":{"gte":1250.495,"lte":1250.505}');
    expect(text).toContain("totalHT");
  });

  it("plusieurs mots : une clause par mot", () => {
    const where = buildInvoiceListWhere(SOCIETY, "factures", parseInvoiceListQuery({ q: "dupont 2024" }));
    expect((where.AND as unknown[]).length).toBe(4);
  });
});

describe("buildInvoiceListOrderBy", () => {
  it("tri stable (id en second critère)", () => {
    expect(buildInvoiceListOrderBy({ sort: "echeance", order: "desc" })).toEqual([{ dueDate: "desc" }, { id: "desc" }]);
    expect(buildInvoiceListOrderBy({ sort: "montant", order: "asc" })).toEqual([{ totalTTC: "asc" }, { id: "asc" }]);
    expect(buildInvoiceListOrderBy({ sort: "numero", order: "asc" })[0]).toEqual({
      invoiceNumber: { sort: "asc", nulls: "last" },
    });
    expect(buildInvoiceListOrderBy({ sort: "emission", order: "desc" })[0]).toEqual({ issueDate: "desc" });
  });
});
