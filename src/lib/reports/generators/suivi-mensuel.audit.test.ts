import { afterEach, describe, expect, it, vi } from "vitest";
import { PDFDocument, PDFPage } from "pdf-lib";
import { prismaMock } from "@/test/mocks/prisma";
import { isInvoiceInRevenueScope, NOT_BILLED_INVOICE_STATUSES, REVENUE_INVOICE_TYPES } from "@/lib/invoice-revenue-scope";
import * as helpers from "../pdf-helpers";

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { generateSuiviMensuel } from "./suivi-mensuel";

/**
 * Audit A356 à A361 (16/12/2026) : scénarios de l'audit rejoués sur la génération
 * PDF réelle, données en mémoire filtrées par la règle du périmètre revenu.
 */

type Inv = {
  id: string;
  invoiceType: string;
  status: string;
  totalTTC: number;
  issueDate: Date;
  periodStart: Date | null;
  buildingId: string | null;
  tenantId: string;
  tenant: { lastName: string };
  lease: { lot: { id: string; number: string; buildingId: string } } | null;
  creditNoteFor: { invoiceType: string; status: string; buildingId: string | null; lease: Inv["lease"] } | null;
  payments: Array<{ amount: number }>;
  creditNotes: Array<{ totalTTC: number; status: string; invoiceType: string }>;
};
type Pay = { amount: number; paidAt: Date; invoice: Inv };

const MARCH = new Date(2026, 2, 15);
let seq = 0;

function invoice(name: string, lot: number, totalTTC: number, extra: Partial<Inv> = {}): Inv {
  return {
    id: `inv-${++seq}`,
    invoiceType: "APPEL_LOYER",
    status: "VALIDEE",
    totalTTC,
    issueDate: MARCH,
    periodStart: null,
    buildingId: null,
    tenantId: `t-${name}`,
    tenant: { lastName: name },
    lease: { lot: { id: `lot-${lot}`, number: String(lot), buildingId: "b" } },
    creditNoteFor: null,
    payments: [],
    creditNotes: [],
    ...extra,
  };
}

function avoir(origin: Inv, totalTTC: number, extra: Partial<Inv> = {}): Inv {
  const credit = invoice(origin.tenant.lastName, 0, totalTTC, {
    invoiceType: "AVOIR",
    tenantId: origin.tenantId,
    periodStart: origin.periodStart, // copiée par createCreditNote
    lease: origin.lease,
    creditNoteFor: { invoiceType: origin.invoiceType, status: origin.status, buildingId: origin.buildingId, lease: origin.lease },
    ...extra,
  });
  origin.creditNotes.push({ totalTTC, status: credit.status, invoiceType: "AVOIR" });
  return credit;
}

function pay(inv: Inv, amount: number, paidAt = MARCH): Pay {
  inv.payments.push({ amount });
  return { amount, paidAt, invoice: inv };
}

type Range = { gte: Date; lte: Date };
const inRange = (d: Date, r: Range) => d >= r.gte && d <= r.lte;

async function run(invoices: Inv[], payments: Pay[]) {
  prismaMock.building.findMany.mockResolvedValue([{ id: "b", name: "Immeuble test" }] as never);
  // Filtre de la règle commune : période louée (`periodStart`, à défaut `issueDate`) dans l'exercice.
  const exercice = { from: new Date(2026, 0, 1), to: new Date(2026, 11, 31, 23, 59, 59) };
  prismaMock.invoice.findMany.mockImplementation((async () =>
    invoices.filter((i) => isInvoiceInRevenueScope(i, exercice))) as never);
  prismaMock.payment.findMany.mockImplementation((async ({ where }: { where: { paidAt: Range } }) =>
    payments.filter((p) =>
      inRange(p.paidAt, where.paidAt) &&
      (REVENUE_INVOICE_TYPES as readonly string[]).includes(p.invoice.invoiceType) &&
      !(NOT_BILLED_INVOICE_STATUSES as readonly string[]).includes(p.invoice.status),
    )) as never);
  prismaMock.charge.findMany.mockResolvedValue([] as never);

  const rows = vi.spyOn(helpers, "drawTableRow");
  const totals = vi.spyOn(helpers, "drawTotalsRow");
  const headers = vi.spyOn(helpers, "drawTableHeader");
  const subTexts = vi.spyOn(helpers, "drawSubText");
  const texts = vi.spyOn(PDFPage.prototype, "drawText");

  const { buffer } = await generateSuiviMensuel({ societyId: "s", type: "SUIVI_MENSUEL", year: 2026 });
  const pages = (await PDFDocument.load(buffer.toString("base64"))).getPageCount();
  const summary = rows.mock.calls.map((c) => c[3]).filter((cells) => cells.length === 14);
  const detail = rows.mock.calls.map((c) => c[3]).filter((cells) => cells.length === 16)
    .map((cells) => ({ label: cells[0], months: cells.slice(1, 13), fact: cells[13], enc: cells[14], solde: cells[15] }));
  const totalCells = totals.mock.calls.map((c) => c[3]).filter((cells) => cells.length === 16).at(-1);
  const total = totalCells ? { fact: totalCells[13], enc: totalCells[14], solde: totalCells[15] } : null;
  const detailHeaders = headers.mock.calls.filter((c) => c[3][0] === "Locataire — Lot · mois €").length;
  const notes = subTexts.mock.calls.map((c) => c[3]);
  const textCalls = texts.mock.calls.map(([text, options]) => ({ text: String(text), y: options?.y ?? 0 }));
  return { pages, summary, detail, total, detailHeaders, notes, textCalls };
}

const eur = (s: string) => s.replace(/\s/g, " ");

afterEach(() => {
  vi.restoreAllMocks();
  seq = 0;
});

describe("suivi mensuel — audit A356 à A361", () => {
  it("A356 : la facture de l'ancien titulaire reste à son nom, avec son règlement", async () => {
    const old = invoice("Ancien", 1, 1000);
    const r = await run([old], [pay(old, 600)]);
    expect(r.detail).toHaveLength(1);
    expect(r.detail[0].label).toBe("Ancien — 1");
    expect(r.detail.some((d) => d.label.includes("Nouveau"))).toBe(false);
    expect(eur(r.detail[0].solde)).toContain("-400,00");
  });

  it("A356 + A357 : transfert avec avoir — chaque titulaire a son solde, total juste", async () => {
    const old = invoice("Ancien", 1, 1000);
    const credit = avoir(old, -1000);
    const replacement = invoice("Nouveau", 1, 800);
    const r = await run([old, credit, replacement], [pay(replacement, 800)]);
    const byLabel = Object.fromEntries(r.detail.map((d) => [d.label, d]));
    expect(eur(byLabel["Ancien — 1"].fact)).toContain("0,00");
    expect(eur(byLabel["Nouveau — 1"].fact)).toContain("800,00");
    expect(eur(byLabel["Nouveau — 1"].solde)).toContain("0,00");
    expect(eur(r.total!.fact)).toContain("800,00");
    expect(eur(r.total!.solde)).toContain("0,00");
  });

  it("décision du 16/12/2026 : un appel de janvier émis le 20/12 compte en janvier", async () => {
    const jan = invoice("Locataire", 1, 1000, { issueDate: new Date(2025, 11, 20), periodStart: new Date(2026, 0, 1) });
    const decAppel = invoice("Locataire", 1, 900, { issueDate: new Date(2026, 11, 20), periodStart: new Date(2027, 0, 1) });
    const r = await run([jan, decAppel], []);
    const facture = r.summary.find((cells) => cells[0] === "Facturé net des avoirs")!;
    expect(eur(facture[1])).toContain("1 000,00");
    expect(facture[12]).toBe("-");
    expect(eur(facture[13])).toContain("1 000,00");
  });

  it("décision du 16/12/2026 : un avoir émis en mars sur une facture de février se déduit en février", async () => {
    const feb = invoice("Locataire", 1, 1000, { issueDate: new Date(2026, 0, 25), periodStart: new Date(2026, 1, 1) });
    const credit = avoir(feb, -200, { issueDate: new Date(2026, 2, 10) });
    const r = await run([feb, credit], []);
    const facture = r.summary.find((cells) => cells[0] === "Facturé net des avoirs")!;
    expect(eur(facture[2])).toContain("800,00");
    expect(facture[3]).toBe("-");
    expect(r.detail[0].months[1]).toBe("800");
  });

  it("A357 : un avoir de 300 € est déduit ; un mois négatif reste affiché", async () => {
    const old = invoice("Ancien", 1, 1000);
    // Facture d'origine sans période : l'avoir est rattaché à sa propre date d'émission.
    const credit = avoir(old, -300, { issueDate: new Date(2026, 3, 10) });
    const r = await run([old, credit], [pay(old, 700)]);
    expect(eur(r.total!.fact)).toContain("700,00");
    expect(eur(r.total!.solde)).toContain("0,00");
    expect(eur(r.total!.solde)).not.toContain("-");
    // Récapitulatif : mars 1 000 €, avril −300 €, année 700 €.
    const facture = r.summary.find((cells) => cells[0] === "Facturé net des avoirs")!;
    expect(eur(facture[3])).toContain("1 000,00");
    expect(eur(facture[4])).toContain("-300,00");
    expect(eur(facture[13])).toContain("700,00");
    expect(r.detail[0].months[3]).toBe("-300");
  });

  it("A358 : le passage en irrécouvrable conserve facturé et encaissé, la perte est indiquée", async () => {
    const build = (status: string) => {
      seq = 0;
      const a = invoice("LocataireA", 1, 1000, { status });
      const b = invoice("LocataireB", 2, 500);
      return { invoices: [a, b], payments: [pay(a, 200)] };
    };
    const before = build("LITIGIEUX");
    const r1 = await run(before.invoices, before.payments);
    vi.restoreAllMocks();
    const after = build("IRRECOUVRABLE");
    const r2 = await run(after.invoices, after.payments);
    expect(r2.detail).toHaveLength(r1.detail.length);
    expect(r2.total).toEqual(r1.total);
    expect(eur(r2.total!.fact)).toContain("1 500,00");
    expect(eur(r2.total!.enc)).toContain("200,00");
    expect(r1.notes.some((n) => n.includes("irrécouvrable"))).toBe(false);
    expect(r2.notes.some((n) => eur(n).includes("800,00") && n.includes("irrécouvrable"))).toBe(true);
  });

  it("A359 : 40 locataires — aucune ligne sous la marge basse, en-tête répété", async () => {
    const data = Array.from({ length: 40 }, (_, i) => invoice(`Habitant${100 + i}`, i, 100));
    const r = await run(data, []);
    const names = r.textCalls.filter((t) => t.text.startsWith("Habitant"));
    expect(names).toHaveLength(40);
    expect(names.every((t) => t.y >= 40)).toBe(true);
    expect(r.pages).toBeGreaterThanOrEqual(3); // couverture + au moins deux pages de données
    expect(r.detailHeaders).toBeGreaterThanOrEqual(2);
    // La ligne TOTAL est dessinée au-dessus de la marge basse aussi.
    const totalText = r.textCalls.filter((t) => t.text === "TOTAL");
    expect(totalText.every((t) => t.y >= 40)).toBe(true);
  });

  it("relecture : deux SCI au nom long sur le lot 101 — seul le nom est tronqué, lot et (2) restent", async () => {
    const long = "Société Civile Immobilière des Grands Boulevards Parisiens et Associés";
    const a = invoice("x", 101, 1000, { tenantId: "t1", tenant: { companyName: long } as never });
    const b = invoice("x", 101, 900, { tenantId: "t2", tenant: { companyName: long } as never });
    const r = await run([a, b], []);
    expect(r.detail).toHaveLength(2);
    expect(r.detail[0].label.endsWith("— 101")).toBe(true);
    expect(r.detail[1].label.endsWith("— 101 (2)")).toBe(true);
    expect(r.detail[0].label).toContain("…");
    // Le texte réellement dessiné garde le suffixe (pas de coupure par la largeur ni à 40 caractères).
    const drawn = r.textCalls.map((t) => t.text).filter((t) => t.startsWith("Société Civile"));
    expect(drawn).toEqual([r.detail[0].label, r.detail[1].label]);
    // Ordre stable : t1 (facture 1) avant t2.
    expect(eur(r.detail[0].fact)).toContain("1 000,00");
  });

  it("relecture : montants mensuels du détail lisibles (euros arrondis, sans symbole)", async () => {
    const big = invoice("Gros", 1, 123456.78);
    const r = await run([big], []);
    expect(r.detail[0].months[2]).toBe("123 457");
    const drawn = r.textCalls.map((t) => t.text);
    expect(drawn).toContain("123 457");
  });

  it("relecture : un montant mensuel d'un million ou plus s'affiche « 1,2 M », jamais tronqué", async () => {
    const huge = invoice("Très gros", 1, 1_234_567.89);
    const r = await run([huge], []);
    expect(r.detail[0].months[2]).toBe("1,2 M");
    const drawn = r.textCalls.map((t) => t.text);
    expect(drawn).toContain("1,2 M");
    // Avant : montant coupé par la largeur de colonne sans marque (« 1 234 56 ») ; désormais
    // toute troncature d'une cellule finit par « … » (récapitulatif en euros compris).
    expect(drawn.filter((t) => /^-?\d[\d  ]*(,\d*)?$/.test(t) && t.replace(/\D/g, "").startsWith("123456"))).toEqual([]);
  });

  it("relecture : 999 999,60 € arrondi au million s'affiche « 1,0 M »", async () => {
    const r = await run([invoice("Pile", 1, 999_999.6)], []);
    expect(r.detail[0].months[2]).toBe("1,0 M");
  });

  it("relecture : mention des pertes complète, sur plusieurs lignes", async () => {
    const lost = Array.from({ length: 8 }, (_, i) =>
      invoice(`Locataire au nom assez long numéro ${i}`, 200 + i, 1000, { status: "IRRECOUVRABLE" }));
    const r = await run(lost, []);
    const lines = r.notes.filter((n) => !n.startsWith("Dont créances"));
    expect(lines.length).toBeGreaterThan(1);
    const joined = lines.join(" ");
    for (let i = 0; i < 8; i++) expect(joined).toContain(`numéro ${i} — ${200 + i}`);
    expect(joined).not.toContain("…");
  });

  it("A360 : un encaissement de l'exercice sur un appel antérieur a sa ligne ; lignes = total", async () => {
    const old = invoice("Ancien", 1, 400, { issueDate: new Date(2025, 11, 15) });
    const other = invoice("Autre", 2, 800);
    const r = await run([other], [pay(old, 400)]);
    expect(r.detail).toHaveLength(2);
    const ancien = r.detail.find((d) => d.label === "Ancien — 1")!;
    expect(eur(ancien.enc)).toContain("400,00");
    expect(eur(r.total!.enc)).toContain("400,00");
    expect(eur(r.total!.fact)).toContain("800,00");
  });

  it("A360 : immeuble sans facturation dans l'exercice mais avec encaissement — détail affiché", async () => {
    const old = invoice("Ancien", 1, 400, { issueDate: new Date(2025, 11, 15) });
    const r = await run([], [pay(old, 400)]);
    expect(r.detail).toHaveLength(1);
    expect(eur(r.total!.enc)).toContain("400,00");
  });

  it("A361 : deux refacturations sans bail restent séparées par titulaire", async () => {
    const direct = (name: string, amount: number) =>
      invoice(name, 0, amount, { invoiceType: "REFACTURATION", lease: null, buildingId: "b" });
    const a = direct("Alpha", 300);
    const b = direct("Beta", 700);
    const r = await run([a, b], [pay(b, 700)]);
    expect(r.detail.map((d) => d.label)).toEqual(["Alpha", "Beta"]);
    expect(eur(r.detail[0].solde)).toContain("-300,00");
    expect(eur(r.detail[1].solde)).toContain("0,00");
    expect(r.detail.some((d) => d.label.includes("N/A"))).toBe(false);
  });

  it("A361 : un avoir sans bail est rattaché à l'immeuble de sa refacturation d'origine", async () => {
    const a = invoice("Alpha", 0, 300, { invoiceType: "REFACTURATION", lease: null, buildingId: "b" });
    const credit = avoir(a, -100, { lease: null, buildingId: null });
    const r = await run([a, credit], []);
    expect(r.detail).toHaveLength(1);
    expect(eur(r.detail[0].fact)).toContain("200,00");
  });
});
