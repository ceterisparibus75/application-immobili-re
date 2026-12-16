// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

const { importInboundAttachment } = vi.hoisted(() => ({ importInboundAttachment: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/supplier-inbound-import", () => ({
  createInboundImportDeps: vi.fn(() => ({})),
  importInboundAttachment,
  INBOUND_PROCESSING_STALE_MS: 600_000,
}));

import { retrySupplierInboundAttachment } from "./supplier-inbound";

const SOCIETY_ID = "society-1";

describe("retrySupplierInboundAttachment (A225 — reprise manuelle)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID);
  });

  it("reprend une pièce en erreur et confirme l'import", async () => {
    prismaMock.supplierInboundAttachment.findFirst.mockResolvedValue({ id: "sia-1", status: "ERROR", lastAttemptAt: new Date(0), fileName: "f.pdf" } as never);
    importInboundAttachment.mockResolvedValue({ id: "sia-1", status: "IMPORTED", invoiceId: "inv-1", imported: true });

    const result = await retrySupplierInboundAttachment(SOCIETY_ID, "sia-1");

    expect(result).toEqual({ success: true, data: { status: "IMPORTED", invoiceId: "inv-1" } });
    expect(prismaMock.supplierInboundAttachment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "sia-1", societyId: SOCIETY_ID } }),
    );
  });

  it("renvoie le motif si l'import échoue encore", async () => {
    prismaMock.supplierInboundAttachment.findFirst.mockResolvedValue({ id: "sia-1", status: "ERROR", lastAttemptAt: new Date(0), fileName: "f.pdf" } as never);
    importInboundAttachment.mockResolvedValue({ id: "sia-1", status: "ERROR", error: "Téléchargement de la pièce refusé (HTTP 404).", imported: false });

    const result = await retrySupplierInboundAttachment(SOCIETY_ID, "sia-1");

    expect(result).toEqual({ success: false, error: "Téléchargement de la pièce refusé (HTTP 404)." });
  });

  it("refuse de réimporter une pièce déjà importée ou d'une autre société", async () => {
    prismaMock.supplierInboundAttachment.findFirst.mockResolvedValueOnce({ id: "sia-1", status: "IMPORTED", lastAttemptAt: null, fileName: "f.pdf" } as never);
    expect(await retrySupplierInboundAttachment(SOCIETY_ID, "sia-1")).toEqual({ success: false, error: "Cette pièce a déjà été importée." });

    prismaMock.supplierInboundAttachment.findFirst.mockResolvedValueOnce(null);
    expect(await retrySupplierInboundAttachment(SOCIETY_ID, "autre")).toEqual({ success: false, error: "Pièce jointe introuvable" });
    expect(importInboundAttachment).not.toHaveBeenCalled();
  });
});
