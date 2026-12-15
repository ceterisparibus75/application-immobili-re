import { describe, expect, it } from "vitest";

import type { InvoiceLineNature } from "@/lib/accounting-automation";
import {
  buildReclassificationLines,
  computeRevenueReclassification,
  type ReclassificationEntryInput,
  type ReclassificationFiscalYear,
} from "./accounting-reclassification";

const TARGETS: Record<InvoiceLineNature, { code: string; label: string }> = {
  LOYER_HABITATION: { code: "706100", label: "Loyers - Locaux d'habitation" },
  LOYER_COMMERCIAL: { code: "706200", label: "Loyers - Locaux commerciaux" },
  LOYER_PARKING: { code: "706300", label: "Loyers - Parkings" },
  LOYER_DIVERS: { code: "706400", label: "Loyers - Divers" },
  CHARGES: { code: "708100", label: "Charges locatives refacturees" },
  DEPOT_GARANTIE: { code: "165000", label: "Depots et cautionnements recus" },
};

const FY_2025: ReclassificationFiscalYear = {
  id: "fy-2025",
  year: 2025,
  startDate: new Date("2025-01-01"),
  endDate: new Date("2025-12-31"),
  isClosed: true,
};
const FY_2026: ReclassificationFiscalYear = {
  id: "fy-2026",
  year: 2026,
  startDate: new Date("2026-01-01"),
  endDate: new Date("2026-12-31"),
  isClosed: false,
};
const OD_DATE = new Date("2026-12-14T10:00:00Z");

function commercialInvoiceEntry(
  overrides: Partial<ReclassificationEntryInput> = {}
): ReclassificationEntryInput {
  return {
    entryId: "je-1",
    fiscalYearId: "fy-2026",
    entryDate: new Date("2026-11-01"),
    status: "VALIDEE",
    invoice: {
      id: "inv-1",
      invoiceNumber: "F-2026-001",
      issueDate: new Date("2026-11-01T10:00:00Z"),
      invoiceType: "APPEL_LOYER",
      originInvoiceType: null,
      totalTTC: 1500,
      lease: { leaseType: "COMMERCIAL_369", destination: "COMMERCE" },
      lines: [
        { label: "Loyer novembre 2026", totalHT: 1000, accountingAccountCode: null },
        { label: "Provision sur charges", totalHT: 300, accountingAccountCode: null },
        { label: "Dépôt de garantie", totalHT: 200, accountingAccountCode: null },
      ],
    },
    lines: [
      { accountCode: "411000", label: "SARL Dupont", debit: 1500, credit: 0 },
      { accountCode: "706100", label: "Loyer novembre 2026", debit: 0, credit: 1000 },
      { accountCode: "706100", label: "Provision sur charges", debit: 0, credit: 300 },
      { accountCode: "706100", label: "Dépôt de garantie", debit: 0, credit: 200 },
    ],
    ...overrides,
  };
}

function run(entries: ReclassificationEntryInput[]) {
  return computeRevenueReclassification({
    entries,
    fiscalYears: [FY_2025, FY_2026],
    odDate: OD_DATE,
    targetAccounts: TARGETS,
  });
}

describe("computeRevenueReclassification", () => {
  it("cas mixte : ventile loyer commercial, charges et dépôt, laisse le loyer d'habitation", () => {
    const habitation: ReclassificationEntryInput = {
      entryId: "je-2",
      fiscalYearId: "fy-2026",
      entryDate: new Date("2026-11-01"),
      status: "BROUILLON",
      invoice: {
        id: "inv-2",
        invoiceNumber: "F-2026-002",
        issueDate: new Date("2026-11-01T10:00:00Z"),
        invoiceType: "APPEL_LOYER",
        originInvoiceType: null,
        totalTTC: 850,
        lease: { leaseType: "HABITATION_VIDE", destination: "HABITATION" },
        lines: [
          { label: "Loyer novembre 2026", totalHT: 800, accountingAccountCode: null },
          { label: "Provision sur charges", totalHT: 50, accountingAccountCode: null },
        ],
      },
      lines: [
        { accountCode: "411000", label: "M. Martin", debit: 850, credit: 0 },
        { accountCode: "706100", label: "Loyer novembre 2026", debit: 0, credit: 800 },
        { accountCode: "706100", label: "Provision sur charges", debit: 0, credit: 50 },
      ],
    };
    const plan = run([commercialInvoiceEntry(), habitation]);

    expect(plan.fiscalYear).toEqual({ id: "fy-2026", year: 2026 });
    expect(plan.targets.map((t) => [t.accountCode, t.amount])).toEqual([
      ["165000", 200],
      ["706200", 1000],
      ["708100", 350],
    ]);
    expect(plan.totalAmount).toBe(1550);
    expect(plan.invoiceCount).toBe(2);
    expect(plan.invoices).toEqual([
      { invoiceId: "inv-1", invoiceNumber: "F-2026-001", amount: 1500 },
      { invoiceId: "inv-2", invoiceNumber: "F-2026-002", amount: 50 },
    ]);
  });

  it("avoir : montant négatif (le 706100 avait été débité)", () => {
    const avoir = commercialInvoiceEntry({
      invoice: {
        ...commercialInvoiceEntry().invoice,
        id: "av-1",
        invoiceNumber: "AV-2026-001",
        issueDate: new Date("2026-11-01T10:00:00Z"),
        invoiceType: "AVOIR",
        originInvoiceType: "APPEL_LOYER",
        totalTTC: -300,
        lines: [{ label: "Avoir : Provision sur charges", totalHT: -300, accountingAccountCode: null }],
      },
      lines: [
        { accountCode: "411000", label: "SARL Dupont", debit: 0, credit: 300 },
        { accountCode: "706100", label: "Avoir : Provision sur charges", debit: 300, credit: 0 },
      ],
    });
    const plan = run([avoir]);
    expect(plan.targets).toEqual([
      expect.objectContaining({ accountCode: "708100", amount: -300 }),
    ]);
  });

  it("écriture déjà ventilée : rien à reclasser", () => {
    const plan = run([
      commercialInvoiceEntry({
        lines: [
          { accountCode: "411000", label: "SARL Dupont", debit: 1500, credit: 0 },
          { accountCode: "706200", label: "Loyer novembre 2026", debit: 0, credit: 1000 },
          { accountCode: "708100", label: "Provision sur charges", debit: 0, credit: 300 },
          { accountCode: "165000", label: "Dépôt de garantie", debit: 0, credit: 200 },
        ],
      }),
    ]);
    expect(plan.targets).toEqual([]);
    expect(plan.invoiceCount).toBe(0);
  });

  it("ligne au compte saisi à la main : jamais reclassée", () => {
    const base = commercialInvoiceEntry();
    const plan = run([
      commercialInvoiceEntry({
        invoice: {
          ...base.invoice,
          lines: base.invoice.lines.map((line) => ({ ...line, accountingAccountCode: "706100" })),
        },
      }),
    ]);
    expect(plan.targets).toEqual([]);
  });

  it("exercice clôturé exclu (par exercice ou par statut CLOTUREE)", () => {
    const plan = run([
      commercialInvoiceEntry({ fiscalYearId: "fy-2025", entryDate: new Date("2025-11-01") }),
      commercialInvoiceEntry({ entryId: "je-9", status: "CLOTUREE" }),
    ]);
    expect(plan.targets).toEqual([]);
    expect(plan.skippedClosedCount).toBe(2);
  });

  it("autre exercice ouvert que celui de la date de l'OD : écarté et compté", () => {
    const fy2027: ReclassificationFiscalYear = {
      id: "fy-2027",
      year: 2027,
      startDate: new Date("2027-01-01"),
      endDate: new Date("2027-12-31"),
      isClosed: false,
    };
    const plan = computeRevenueReclassification({
      entries: [commercialInvoiceEntry()],
      fiscalYears: [FY_2026, fy2027],
      odDate: new Date("2027-01-10"),
      targetAccounts: TARGETS,
    });
    expect(plan.targets).toEqual([]);
    expect(plan.skippedOtherYearCount).toBe(1);
  });

  it("écriture sans fiscalYearId : rattachée par sa date", () => {
    const plan = run([commercialInvoiceEntry({ fiscalYearId: null })]);
    expect(plan.totalAmount).toBe(1500);
  });

  it("idempotent : même entrée, même plan ; plafonné au montant réellement au 706100", () => {
    const entries = [commercialInvoiceEntry()];
    expect(run(entries)).toEqual(run(entries));

    const partial = run([
      commercialInvoiceEntry({
        lines: [
          { accountCode: "411000", label: "SARL Dupont", debit: 1500, credit: 0 },
          { accountCode: "706200", label: "Loyer novembre 2026", debit: 0, credit: 1000 },
          { accountCode: "706100", label: "Provision sur charges", debit: 0, credit: 120 },
          { accountCode: "708100", label: "Provision sur charges", debit: 0, credit: 180 },
          { accountCode: "165000", label: "Dépôt de garantie", debit: 0, credit: 200 },
        ],
      }),
    ]);
    expect(partial.targets.map((t) => [t.accountCode, t.amount])).toEqual([["708100", 120]]);
  });
});

describe("buildReclassificationLines", () => {
  it("débit 706100 / crédit cible, équilibrée ; sens inversé pour un solde négatif", () => {
    const lines = buildReclassificationLines(
      [
        { nature: "LOYER_COMMERCIAL", accountCode: "706200", accountLabel: "", amount: 1000 },
        { nature: "CHARGES", accountCode: "708100", accountLabel: "", amount: -50 },
      ],
      "acc-706100",
      { "706200": "acc-706200", "708100": "acc-708100" }
    );
    expect(lines).toEqual([
      expect.objectContaining({ accountId: "acc-706100", debit: 1000, credit: 0 }),
      expect.objectContaining({ accountId: "acc-706200", debit: 0, credit: 1000 }),
      expect.objectContaining({ accountId: "acc-706100", debit: 0, credit: 50 }),
      expect.objectContaining({ accountId: "acc-708100", debit: 50, credit: 0 }),
    ]);
    const debit = lines.reduce((s, l) => s + l.debit, 0);
    const credit = lines.reduce((s, l) => s + l.credit, 0);
    expect(debit).toBe(credit);
  });
});

describe("computeRevenueReclassification — audit Codex du 15/12/2026", () => {
  it("A139 : deux lignes de même libellé (automatique 100 € en 708100, manuelle 50 € en 706100) — rien n'est déplacé, la facture est signalée", () => {
    const plan = run([
      {
        entryId: "je-a139",
        fiscalYearId: "fy-2026",
        entryDate: new Date("2026-11-01"),
        status: "VALIDEE",
        invoice: {
          id: "inv-a139",
          invoiceNumber: "F-2026-139",
          issueDate: new Date("2026-11-01T10:00:00Z"),
          invoiceType: "APPEL_LOYER",
          originInvoiceType: null,
          totalTTC: 150,
          lease: { leaseType: "COMMERCIAL_369", destination: "COMMERCE" },
          lines: [
            { label: "Provision sur charges", totalHT: 100, accountingAccountCode: null },
            { label: "Provision sur charges", totalHT: 50, accountingAccountCode: "706100" },
          ],
        },
        lines: [
          { accountCode: "411000", label: "SARL Dupont", debit: 150, credit: 0 },
          { accountCode: "708100", label: "Provision sur charges", debit: 0, credit: 100 },
          { accountCode: "706100", label: "Provision sur charges", debit: 0, credit: 50 },
        ],
      },
    ]);
    expect(plan.targets).toEqual([]);
    expect(plan.totalAmount).toBe(0);
    expect(plan.ambiguousInvoices).toEqual([
      { invoiceId: "inv-a139", invoiceNumber: "F-2026-139", labels: ["Provision sur charges"] },
    ]);
  });

  it("A139 : les autres libellés, non ambigus, de la même facture restent reclassés", () => {
    const base = commercialInvoiceEntry();
    const plan = run([
      commercialInvoiceEntry({
        invoice: {
          ...base.invoice,
          lines: [
            ...base.invoice.lines,
            { label: "Provision sur charges", totalHT: 0, accountingAccountCode: "706100" },
          ],
        },
      }),
    ]);
    expect(plan.targets.map((t) => [t.accountCode, t.amount])).toEqual([
      ["165000", 200],
      ["706200", 1000],
    ]);
    expect(plan.ambiguousInvoices[0]?.labels).toEqual(["Provision sur charges"]);
  });

  it("A141 : seule la facture datée avant le 14/12/2026 (jour de Paris) est reclassée", () => {
    const base = commercialInvoiceEntry();
    const plan = run([
      // 13/12/2026 à 23 h 30 à Paris (22 h 30 UTC) : avant la borne.
      commercialInvoiceEntry({
        entryDate: new Date("2026-12-13T22:30:00Z"),
        invoice: { ...base.invoice, issueDate: new Date("2026-12-13T22:30:00Z") },
      }),
      // 14/12/2026 à 0 h 30 à Paris (13/12 à 23 h 30 UTC) : après la borne.
      commercialInvoiceEntry({
        entryId: "je-after",
        entryDate: new Date("2026-12-13T23:30:00Z"),
        invoice: { ...base.invoice, id: "inv-after", issueDate: new Date("2026-12-13T23:30:00Z") },
      }),
    ]);
    expect(plan.invoiceCount).toBe(1);
    expect(plan.invoices[0].invoiceId).toBe("inv-1");
    expect(plan.totalAmount).toBe(1500);
    expect(plan.skippedAfterCutoffCount).toBe(1);
  });
});
