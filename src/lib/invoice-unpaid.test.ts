import { describe, it, expect } from "vitest";
import {
  INVOICE_REMAINING_DUE_SELECT,
  invoiceRemainingDue,
  isInvoiceOverdue,
  isInvoiceUnpaid,
  UNPAID_INVOICE_STATUSES,
  unpaidInvoiceWhere,
  isBalanceAdjustmentOpenAsOf,
} from "./invoice-unpaid";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const PAST = new Date("2026-12-01T00:00:00.000Z");
const FUTURE = new Date("2027-01-05T00:00:00.000Z");

function facture(overrides: Record<string, unknown> = {}) {
  return { invoiceType: "APPEL_LOYER", status: "ENVOYEE", totalTTC: 1000, dueDate: PAST, payments: [], creditNotes: [], ...overrides };
}

describe("règle unique des impayés — statuts", () => {
  const impayes = ["VALIDEE", "ENVOYEE", "EN_ATTENTE", "EN_RETARD", "PARTIELLEMENT_PAYE", "RELANCEE", "LITIGIEUX"];
  const exclus = ["BROUILLON", "ANNULEE", "PAYE", "IRRECOUVRABLE"];

  it("liste exactement les statuts émis non soldés", () => {
    expect([...UNPAID_INVOICE_STATUSES]).toEqual(impayes);
  });
  it.each(impayes)("%s : impayée tant qu'il reste un montant dû", (status) => {
    expect(isInvoiceUnpaid(facture({ status }))).toBe(true);
    expect(invoiceRemainingDue(facture({ status }))).toBe(1000);
  });
  it.each(exclus)("%s : jamais impayée", (status) => {
    expect(isInvoiceUnpaid(facture({ status }))).toBe(false);
    expect(invoiceRemainingDue(facture({ status }))).toBe(0);
  });
});

describe("règle unique des impayés — types", () => {
  it.each(["AVOIR", "QUITTANCE"])("%s : jamais impayé", (invoiceType) => {
    expect(isInvoiceUnpaid(facture({ invoiceType, status: "EN_RETARD" }))).toBe(false);
  });
  it.each(["APPEL_LOYER", "REGULARISATION_CHARGES", "REFACTURATION", "DEPOT_DE_GARANTIE"])("%s : créance sur le locataire", (invoiceType) => {
    expect(isInvoiceUnpaid(facture({ invoiceType }))).toBe(true);
  });
});

describe("règle unique des impayés — reste dû", () => {
  it("paiement partiel", () => {
    expect(invoiceRemainingDue(facture({ status: "PARTIELLEMENT_PAYE", payments: [{ amount: 400 }] }))).toBe(600);
  });
  it("avoir partiel", () => {
    expect(invoiceRemainingDue(facture({ creditNotes: [{ totalTTC: -250, status: "PAYE", invoiceType: "AVOIR" }] }))).toBe(750);
  });
  it("avoir total non lettré : facture soldée, plus impayée", () => {
    const inv = facture({ status: "EN_RETARD", creditNotes: [{ totalTTC: -1000, status: "VALIDEE", invoiceType: "AVOIR" }] });
    expect(invoiceRemainingDue(inv)).toBe(0);
    expect(isInvoiceUnpaid(inv)).toBe(false);
    expect(isInvoiceOverdue(inv, NOW)).toBe(false);
  });
  it("paiements + avoir couvrent exactement le total", () => {
    expect(isInvoiceUnpaid(facture({ payments: [{ amount: 700 }], creditNotes: [{ totalTTC: -300, status: "VALIDEE" }] }))).toBe(false);
  });
  it("moins d'un centime restant : soldée", () => {
    expect(isInvoiceUnpaid(facture({ payments: [{ amount: 999.995 }] }))).toBe(false);
  });
  it("gestion de tiers : reste dû sur le net attendu", () => {
    const inv = facture({ isThirdPartyManaged: true, expectedNetAmount: 920, payments: [{ amount: 920 }] });
    expect(isInvoiceUnpaid(inv)).toBe(false);
    expect(invoiceRemainingDue(inv, { basis: "locataire" })).toBe(80);
  });
  it("gestion de tiers sans net renseigné : TTC", () => {
    expect(invoiceRemainingDue(facture({ isThirdPartyManaged: true, expectedNetAmount: null }))).toBe(1000);
  });
});

describe("règle unique des impayés — échéance", () => {
  it("échue si dueDate < maintenant", () => {
    expect(isInvoiceOverdue(facture({ dueDate: PAST }), NOW)).toBe(true);
  });
  it("non échue si dueDate future, même au statut EN_RETARD", () => {
    expect(isInvoiceOverdue(facture({ dueDate: FUTURE, status: "EN_RETARD" }), NOW)).toBe(false);
  });
  it("non échue à l'instant exact de l'échéance", () => {
    expect(isInvoiceOverdue(facture({ dueDate: NOW }), NOW)).toBe(false);
  });
  it("VALIDEE échue (jamais marquée EN_RETARD) : comptée", () => {
    expect(isInvoiceOverdue(facture({ status: "VALIDEE" }), NOW)).toBe(true);
  });
});

describe("unpaidInvoiceWhere", () => {
  it("filtre société, types et statuts (dépôts de garantie exclus par défaut)", () => {
    expect(unpaidInvoiceWhere({ societyId: "soc-1" })).toEqual({
      societyId: "soc-1",
      invoiceType: { notIn: ["AVOIR", "QUITTANCE", "DEPOT_DE_GARANTIE"] },
      status: { in: [...UNPAID_INVOICE_STATUSES] },
    });
  });
  it("plusieurs sociétés + échéance", () => {
    const where = unpaidInvoiceWhere({ societyId: ["a", "b"], overdueAt: NOW });
    expect(where.societyId).toEqual({ in: ["a", "b"] });
    expect(where.dueDate).toEqual({ lt: NOW });
  });
  it("liste de sociétés vide : filtre présent qui ne renvoie rien", () => {
    expect(unpaidInvoiceWhere({ societyId: [] }).societyId).toEqual({ in: [] });
  });
  it("refuse une société absente", () => {
    expect(() => unpaidInvoiceWhere({ societyId: "" })).toThrow(/société obligatoire/);
  });
  it("restreint les types sans jamais réintroduire AVOIR ni QUITTANCE", () => {
    const where = unpaidInvoiceWhere({ societyId: "s", invoiceTypes: ["APPEL_LOYER", "AVOIR", "REFACTURATION"] });
    expect(where.invoiceType).toEqual({ in: ["APPEL_LOYER", "REFACTURATION"] });
  });
  it("dépôts de garantie : inclus pour les relances et le rapprochement", () => {
    expect(unpaidInvoiceWhere({ societyId: "s", deposits: "include" }).invoiceType).toEqual({ notIn: ["AVOIR", "QUITTANCE"] });
  });
  it("dépôts de garantie : suivi à part (seuls)", () => {
    expect(unpaidInvoiceWhere({ societyId: "s", deposits: "only" }).invoiceType).toEqual({ in: ["DEPOT_DE_GARANTIE"] });
    expect(unpaidInvoiceWhere({ societyId: "s", deposits: "only", invoiceTypes: ["APPEL_LOYER"] }).invoiceType).toEqual({ in: [] });
  });
  it("une liste de types n'y réintroduit pas le dépôt de garantie, sauf s'il est inclus", () => {
    expect(unpaidInvoiceWhere({ societyId: "s", invoiceTypes: ["APPEL_LOYER", "DEPOT_DE_GARANTIE"] }).invoiceType).toEqual({ in: ["APPEL_LOYER"] });
    expect(unpaidInvoiceWhere({ societyId: "s", deposits: "include", invoiceTypes: ["APPEL_LOYER", "DEPOT_DE_GARANTIE"] }).invoiceType).toEqual({
      in: ["APPEL_LOYER", "DEPOT_DE_GARANTIE"],
    });
  });
  it("écarte un statut par choix d'écran (relances sans LITIGIEUX)", () => {
    const where = unpaidInvoiceWhere({ societyId: "s", excludeStatuses: ["LITIGIEUX"] });
    expect((where.status as { in: string[] }).in).not.toContain("LITIGIEUX");
    expect((where.status as { in: string[] }).in).toContain("RELANCEE");
  });
  it("le select charge paiements et avoirs émis seulement", () => {
    expect(INVOICE_REMAINING_DUE_SELECT.creditNotes.where).toEqual({ invoiceType: "AVOIR", status: { notIn: ["BROUILLON", "ANNULEE"] } });
    expect(INVOICE_REMAINING_DUE_SELECT.payments).toEqual({ select: { amount: true } });
  });
});

// ─── Audit Codex du 16/12/2026, A178 : reste dû à une date d'arrêté ───

describe("règle unique des impayés — reste dû à une date (A178)", () => {
  const ARRETE = new Date("2026-12-31T12:00:00.000Z");

  it("une facture réglée en 2027 reste due de 1 000 € au 31/12/2026, statut PAYE compris", () => {
    const f = facture({
      status: "PAYE",
      issueDate: new Date("2026-12-01T09:00:00.000Z"),
      payments: [{ amount: 1000, paidAt: new Date("2027-01-05T09:00:00.000Z") }],
    });
    expect(invoiceRemainingDue(f)).toBe(0);
    expect(invoiceRemainingDue(f, { asOf: ARRETE })).toBe(1000);
  });

  it("compte au jour civil de Paris : règlement du 31/12 à 23 h 30 retenu, avoir du 01/01 à 00 h 30 écarté", () => {
    const f = facture({
      status: "PARTIELLEMENT_PAYE",
      issueDate: new Date("2026-12-01T09:00:00.000Z"),
      payments: [{ amount: 300, paidAt: new Date("2026-12-31T22:30:00.000Z") }],
      creditNotes: [{ totalTTC: -200, status: "VALIDEE", invoiceType: "AVOIR", issueDate: new Date("2026-12-31T23:30:00.000Z") }],
    });
    expect(invoiceRemainingDue(f, { asOf: ARRETE })).toBe(700);
  });

  it("facture émise après la date d'arrêté, annulée ou en perte : rien de dû", () => {
    expect(invoiceRemainingDue(facture({ issueDate: new Date("2027-01-02T09:00:00.000Z") }), { asOf: ARRETE })).toBe(0);
    expect(invoiceRemainingDue(facture({ status: "ANNULEE", issueDate: PAST }), { asOf: ARRETE })).toBe(0);
    expect(invoiceRemainingDue(facture({ status: "IRRECOUVRABLE", issueDate: PAST }), { asOf: ARRETE })).toBe(0);
  });

  it("refuse de calculer sans les dates des paiements et des avoirs", () => {
    expect(() => invoiceRemainingDue(facture({ payments: [{ amount: 100 }] }), { asOf: ARRETE })).toThrow(/paidAt/);
    expect(() =>
      invoiceRemainingDue(facture({ creditNotes: [{ totalTTC: -100, status: "VALIDEE", invoiceType: "AVOIR" }] }), { asOf: ARRETE }),
    ).toThrow(/issueDate/);
  });
});

describe("isBalanceAdjustmentOpenAsOf (A278-A279)", () => {
  const asOf = new Date("2026-12-31T12:00:00Z");
  const base = { amount: 450, dueDate: new Date("2026-03-01T00:00:00Z") };

  it("reprise non rapprochée et échue : ouverte", () => {
    expect(isBalanceAdjustmentOpenAsOf({ ...base, isReconciled: false }, asOf)).toBe(true);
  });
  it("reprise rapprochée avant l'arrêté : réglée ; après : encore due", () => {
    expect(isBalanceAdjustmentOpenAsOf({ ...base, isReconciled: true, reconciledAt: new Date("2026-06-01") }, asOf)).toBe(false);
    expect(isBalanceAdjustmentOpenAsOf({ ...base, isReconciled: true, reconciledAt: new Date("2027-01-02") }, asOf)).toBe(true);
    expect(isBalanceAdjustmentOpenAsOf({ ...base, isReconciled: true, reconciledAt: null }, asOf)).toBe(false);
  });
  it("crédit (montant négatif) ou échéance postérieure : non comptée", () => {
    expect(isBalanceAdjustmentOpenAsOf({ ...base, amount: -100 }, asOf)).toBe(false);
    expect(isBalanceAdjustmentOpenAsOf({ ...base, dueDate: new Date("2027-01-01T10:00:00Z") }, asOf)).toBe(false);
  });
});
