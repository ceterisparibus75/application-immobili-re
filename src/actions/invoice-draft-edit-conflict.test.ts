/**
 * Modification d'un brouillon validé entre-temps (même faille que A276,
 * 18/12/2026) : updateDraftInvoice, updateDraftDates et updateDraftLines ne
 * réécrivent la facture que si elle est encore en brouillon au moment de
 * l'écriture ; sinon rien n'est modifié et un message explicite est rendu.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { updateDraftDates, updateDraftInvoice, updateDraftLines } from "./invoice-lifecycle";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const INVOICE_ID = "clh3x2z4k0001qh8g7z1y2v3t";

const LINES = [{ label: "Loyer", quantity: 1, unitPrice: 774.19, vatRate: 20 }];

describe("modification d'un brouillon validé entre la lecture et l'écriture", () => {
  beforeEach(() => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    // Lecture : encore un brouillon. Écriture : il vient d'être validé (aucune ligne réservée).
    prismaMock.invoice.findFirst.mockResolvedValue({ id: INVOICE_ID, status: "BROUILLON", invoiceType: "LOYER" } as never);
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 0 } as never);
    prismaMock.$transaction.mockImplementation((async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock)) as never);
  });

  it("updateDraftLines : refus, lignes et totaux intacts", async () => {
    const result = await updateDraftLines(SOCIETY_ID, INVOICE_ID, LINES);
    expect(result.success).toBe(false);
    expect(result.success ? "" : result.error).toContain("vient d'être validé");
    expect(prismaMock.invoiceLine.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: INVOICE_ID, societyId: SOCIETY_ID, status: "BROUILLON" } }),
    );
  });

  it("updateDraftDates : refus, mise à jour conditionnée au statut", async () => {
    const result = await updateDraftDates(SOCIETY_ID, INVOICE_ID, { issueDate: "2026-12-01", dueDate: "2026-12-05" });
    expect(result.success).toBe(false);
    expect(result.success ? "" : result.error).toContain("vient d'être validé");
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("updateDraftInvoice : refus, rien n'est réécrit", async () => {
    const result = await updateDraftInvoice(SOCIETY_ID, INVOICE_ID, {
      issueDate: "2026-12-01",
      dueDate: "2026-12-05",
      lines: LINES,
    } as never);
    expect(result.success).toBe(false);
    expect(result.success ? "" : result.error).toContain("vient d'être validé");
    expect(prismaMock.invoiceLine.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("updateDraftLines : brouillon toujours modifiable, totaux arrondis au centime (A287)", async () => {
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.invoice.update.mockResolvedValue({ id: INVOICE_ID } as never);
    const result = await updateDraftLines(SOCIETY_ID, INVOICE_ID, LINES);
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ totalHT: 774.19, totalVAT: 154.84, totalTTC: 929.03 }),
      }),
    );
  });
});
