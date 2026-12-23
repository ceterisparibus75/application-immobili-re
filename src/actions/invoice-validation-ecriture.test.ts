/**
 * Audit A274 (18/12/2026) — une facture ne passe jamais en VALIDEE sans son
 * écriture de vente. Le vrai `createCustomerInvoiceJournalEntry` est exécuté
 * (non simulé) sur le mock Prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({ sendInvoiceEmail: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { validateBatchInvoices, validateInvoice } from "./invoice-lifecycle";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const GOOD_ID = "clh3x2z4k0001qh8g7z1y2v3t";
const BAD_ID = "clh3x2z4k0002qh8g7z1y2v3t";

type Line = { label: string; totalHT: number; totalVAT: number; accountingAccountCode: null };

/** Détail lu par l'écriture de vente, selon la facture. */
const invoicesForJournal: Record<string, { totalTTC: number; lines: Line[] }> = {
  // Refacturation 1 000 € + remise −100 € : 900 € TTC.
  [GOOD_ID]: {
    totalTTC: 900,
    lines: [
      { label: "Refacturation travaux", totalHT: 1000, totalVAT: 0, accountingAccountCode: null },
      { label: "Remise", totalHT: -100, totalVAT: 0, accountingAccountCode: null },
    ],
  },
  // Lignes incohérentes avec le total (1 000 € de lignes pour 900 € TTC).
  [BAD_ID]: {
    totalTTC: 900,
    lines: [{ label: "Refacturation travaux", totalHT: 1000, totalVAT: 0, accountingAccountCode: null }],
  },
};

function draftHeader(id: string) {
  return { id, invoiceNumber: null, invoiceType: "REFACTURATION", totalTTC: 900, creditNoteForId: null, leaseId: null, periodStart: null, periodEnd: null };
}

function installJournalMocks() {
  prismaMock.journalEntry.findFirst.mockResolvedValue(null);
  prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-1" } as never);
  prismaMock.accountingAccount.findFirst.mockImplementation((async (args: { where: { code: { startsWith: string } } }) => ({
    id: `acc-${args.where.code.startsWith}`,
    code: `${args.where.code.startsWith}000`,
    label: "Compte",
  })) as never);
  prismaMock.$transaction.mockImplementation((async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock)) as never);
  prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 1, invoicePrefix: "FAC" }] as never);
  prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);
}

/** invoice.findFirst : en-tête du brouillon (where.status = BROUILLON) ou détail pour l'écriture. */
function routeInvoiceFindFirst() {
  prismaMock.invoice.findFirst.mockImplementation((async (args: { where: { id: string; status?: string } }) => {
    const id = args.where.id;
    if (args.where.status === "BROUILLON") return draftHeader(id);
    const detail = invoicesForJournal[id];
    if (!detail) return null;
    return {
      id,
      invoiceNumber: "FAC-2026-0001",
      invoiceType: "REFACTURATION",
      issueDate: new Date("2026-11-01"),
      totalVAT: 0,
      lease: null,
      creditNoteFor: null,
      tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
      ...detail,
    };
  }) as never);
}

describe("validation et écriture de vente obligatoire (A274)", () => {
  beforeEach(() => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    installJournalMocks();
    routeInvoiceFindFirst();
  });

  it("refuse une régularisation sans décompte final en validation unitaire et en lot avant numérotation", async () => {
    const draft = { ...draftHeader(BAD_ID), invoiceType: "REGULARISATION_CHARGES", leaseId: "lease",
      periodStart: new Date("2025-01-01"), periodEnd: new Date("2025-12-31") };
    prismaMock.invoice.findFirst.mockResolvedValue(draft as never);
    prismaMock.invoice.findMany.mockResolvedValue([draft] as never);
    prismaMock.chargeRegularization.findFirst.mockResolvedValue(null);
    expect((await validateInvoice(SOCIETY_ID, BAD_ID)).error).toContain("Décompte finalisé");
    const result = await validateBatchInvoices(SOCIETY_ID, [BAD_ID]);
    expect(result.data?.ecartes[0].motif).toContain("Décompte finalisé");
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("validation unitaire d'une facture avec remise : écriture équilibrée à 900 € créée", async () => {
    const result = await validateInvoice(SOCIETY_ID, GOOD_ID);
    expect(result.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledTimes(1);
    const lines = (prismaMock.journalEntry.create.mock.calls[0]![0] as unknown as {
      data: { lines: { create: Array<{ debit: number; credit: number }> } };
    }).data.lines.create;
    expect(lines.reduce((s, l) => s + l.debit, 0)).toBe(1000);
    expect(lines.reduce((s, l) => s + l.credit, 0)).toBe(1000);
    expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({ debit: 900, credit: 0 })]));
  });

  it("validation unitaire : écriture impossible → validation refusée avec message, erreur levée dans la transaction", async () => {
    const result = await validateInvoice(SOCIETY_ID, BAD_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Écriture de vente impossible.*déséquilibrée/);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
    // La transaction a bien été interrompue (la promesse rejette : PostgreSQL annule la transition).
    await expect(prismaMock.$transaction.mock.results[0]!.value).rejects.toThrow(/Écriture de vente impossible/);
  });

  it("validation unitaire : brouillon validé entre-temps par une autre session → refus, aucune écriture", async () => {
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 0 } as never);
    const result = await validateInvoice(SOCIETY_ID, GOOD_ID);
    expect(result).toEqual({ success: false, error: "Facture introuvable ou déjà validée" });
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("validation par lot : la facture sans écriture possible est écartée avec son motif, l'autre est validée", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([draftHeader(GOOD_ID), draftHeader(BAD_ID)] as never);
    const result = await validateBatchInvoices(SOCIETY_ID, [GOOD_ID, BAD_ID]);
    expect(result.success).toBe(true);
    expect(result.data?.validated).toBe(1);
    expect(result.data?.ecartes).toEqual([{ id: BAD_ID, motif: expect.stringMatching(/Écriture de vente impossible/) }]);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledTimes(1);
  });
});
