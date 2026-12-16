/**
 * Webhooks de l'API publique — points d'émission des événements métier
 * (invoice.created, invoice.paid, payment.received, lease.terminated) :
 * émis APRÈS la transaction réussie, une fois par transition réelle, jamais
 * quand la transaction échoue.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const events = vi.hoisted(() => ({
  emitInvoiceEvents: vi.fn(async () => undefined),
  emitPaymentOutcome: vi.fn(async () => undefined),
  emitLeasesTerminated: vi.fn(async () => undefined),
}));
vi.mock("@/lib/webhooks/business-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/webhooks/business-events")>()),
  ...events,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({
  sendInvoiceEmail: vi.fn().mockResolvedValue({ success: true }),
  sendReceiptEmail: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@react-pdf/renderer", () => ({ renderToBuffer: vi.fn().mockResolvedValue(Buffer.from("pdf")) }));
vi.mock("@/lib/invoice-pdf", () => ({ InvoicePdf: () => null }));
vi.mock("@/lib/email-copy", () => ({ getAllEmailCopyBcc: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/quittance", () => ({ generateAndSendQuittance: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { recordPayment, validateBatchInvoices, validateInvoice } from "./invoice-lifecycle";
import { finalizeDueScheduledExits } from "@/lib/lease-exit-finalize";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const INVOICE_ID = "clh3x2z4k0001qh8g7z1y2v3t";

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    id: INVOICE_ID,
    societyId: SOCIETY_ID,
    invoiceNumber: "FAC-2026-0001",
    invoiceType: "APPEL_LOYER",
    status: "ENVOYEE",
    totalHT: 1000,
    totalVAT: 0,
    totalTTC: 1000,
    tenantId: "tenant-1",
    leaseId: "lease-1",
    payments: [],
    creditNotes: [],
    ...overrides,
  };
}

beforeEach(() => {
  events.emitInvoiceEvents.mockClear();
  events.emitPaymentOutcome.mockClear();
  events.emitLeasesTerminated.mockClear();
});

describe("recordPayment → payment.received / invoice.paid", () => {
  beforeEach(() => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.payment.create.mockResolvedValue({ id: "pay-1" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);
  });

  it("règlement qui solde la facture : règlement et facture payée annoncés, après la transaction", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(invoice() as never);
    const result = await recordPayment(SOCIETY_ID, { invoiceId: INVOICE_ID, amount: 1000, paidAt: "2026-12-10" });
    expect(result.success).toBe(true);
    expect(events.emitPaymentOutcome).toHaveBeenCalledTimes(1);
    expect(events.emitPaymentOutcome).toHaveBeenCalledWith(SOCIETY_ID, { paymentIds: ["pay-1"], paidInvoiceIds: [INVOICE_ID] });
    // Émission postérieure à l'écriture du statut (donc à la transaction).
    expect(events.emitPaymentOutcome.mock.invocationCallOrder[0]).toBeGreaterThan(
      prismaMock.invoice.update.mock.invocationCallOrder.at(-1)!
    );
  });

  it("règlement partiel : seulement payment.received", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(invoice() as never);
    await recordPayment(SOCIETY_ID, { invoiceId: INVOICE_ID, amount: 400, paidAt: "2026-12-10" });
    expect(events.emitPaymentOutcome).toHaveBeenCalledWith(SOCIETY_ID, { paymentIds: ["pay-1"], paidInvoiceIds: [] });
  });

  it("transaction en échec (écriture refusée) : rien n'est annoncé", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(invoice() as never);
    prismaMock.payment.create.mockRejectedValue(new Error("base indisponible"));
    const result = await recordPayment(SOCIETY_ID, { invoiceId: INVOICE_ID, amount: 1000, paidAt: "2026-12-10" });
    expect(result.success).toBe(false);
    expect(events.emitPaymentOutcome).not.toHaveBeenCalled();
  });

  it("paiement refusé (facture en brouillon) : rien n'est annoncé", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(invoice({ status: "BROUILLON" }) as never);
    await recordPayment(SOCIETY_ID, { invoiceId: INVOICE_ID, amount: 1000, paidAt: "2026-12-10" });
    expect(events.emitPaymentOutcome).not.toHaveBeenCalled();
  });
});

describe("validation → invoice.created", () => {
  beforeEach(() => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 1, invoicePrefix: "FAC" }] as never);
    // Validation conditionnelle au statut BROUILLON (A274) : updateMany + contrôle du nombre.
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
  });

  it("brouillon validé : facture émise annoncée une fois", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(invoice({ status: "BROUILLON", invoiceNumber: null, leaseId: null }) as never);
    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(events.emitInvoiceEvents).toHaveBeenCalledWith(SOCIETY_ID, "invoice.created", [INVOICE_ID]);
    expect(events.emitInvoiceEvents).not.toHaveBeenCalledWith(SOCIETY_ID, "invoice.paid", expect.anything());
  });

  it("validation en échec (numérotation impossible) : rien n'est annoncé", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(invoice({ status: "BROUILLON", invoiceNumber: null, leaseId: null }) as never);
    prismaMock.invoice.updateMany.mockRejectedValue(new Error("conflit"));
    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(events.emitInvoiceEvents).not.toHaveBeenCalled();
  });

  it("avoir qui solde sa facture d'origine : invoice.created (avoir) et invoice.paid (origine)", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "existing-je" } as never);
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({ id: INVOICE_ID, invoiceNumber: null, invoiceType: "AVOIR", totalTTC: -800, creditNoteForId: "orig-1" } as never)
      .mockResolvedValueOnce({ id: "orig-1", status: "EN_RETARD", totalTTC: 800, payments: [], creditNotes: [] } as never)
      .mockResolvedValueOnce({ id: "orig-1", status: "EN_RETARD", totalTTC: 800, payments: [] } as never);
    const result = await validateInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(events.emitInvoiceEvents).toHaveBeenCalledWith(SOCIETY_ID, "invoice.created", [INVOICE_ID]);
    expect(events.emitInvoiceEvents).toHaveBeenCalledWith(SOCIETY_ID, "invoice.paid", ["orig-1"]);
  });

  it("validation en lot : seules les factures validées sont annoncées, même si une validation suivante échoue", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "id1", invoiceNumber: null, invoiceType: "REFACTURATION", totalTTC: 100, creditNoteForId: null, leaseId: null, periodStart: null, periodEnd: null },
      { id: "id2", invoiceNumber: null, invoiceType: "REFACTURATION", totalTTC: 100, creditNoteForId: null, leaseId: null, periodStart: null, periodEnd: null },
    ] as never);
    prismaMock.invoice.updateMany.mockResolvedValueOnce({ count: 1 } as never).mockRejectedValueOnce(new Error("conflit"));
    const result = await validateBatchInvoices(SOCIETY_ID, ["id1", "id2"]);
    expect(result.success).toBe(false);
    expect(events.emitInvoiceEvents).toHaveBeenCalledWith(SOCIETY_ID, "invoice.created", ["id1"]);
  });
});

describe("sortie programmée atteinte → lease.terminated", () => {
  it("bail résilié par la tâche quotidienne : annoncé après sa transaction ; déjà résilié : rien", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { id: "lease-1", societyId: "soc-a", exitDate: new Date("2026-12-01"), leaseLots: [{ lotId: "lot-1" }] },
      { id: "lease-2", societyId: "soc-b", exitDate: new Date("2026-12-01"), leaseLots: [] },
    ] as never);
    prismaMock.lease.updateMany.mockResolvedValueOnce({ count: 1 } as never).mockResolvedValueOnce({ count: 0 } as never);
    prismaMock.lot.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.leaseTenantHistory.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.legalEvent.updateMany.mockResolvedValue({ count: 0 } as never);
    const result = await finalizeDueScheduledExits(new Date("2026-12-16T10:00:00Z"));
    expect(result.finalized).toBe(1);
    expect(events.emitLeasesTerminated).toHaveBeenCalledTimes(1);
    expect(events.emitLeasesTerminated).toHaveBeenCalledWith("soc-a", ["lease-1"]);
  });

  it("transaction en échec : rien n'est annoncé", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { id: "lease-1", societyId: "soc-a", exitDate: new Date("2026-12-01"), leaseLots: [] },
    ] as never);
    prismaMock.lease.updateMany.mockRejectedValue(new Error("verrou"));
    const result = await finalizeDueScheduledExits(new Date("2026-12-16T10:00:00Z"));
    expect(result.errors).toHaveLength(1);
    expect(events.emitLeasesTerminated).not.toHaveBeenCalled();
  });
});
