// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/encryption", () => ({ decrypt: (v: string) => v.replace(/^enc:/, "") }));

import {
  acknowledgeSupplierInvoiceIban,
  assertSupplierIbanCleared,
  checkSupplierInvoiceIban,
  ibanFingerprint,
  maskIban,
} from "./supplier-iban-check";

const KNOWN = "FR7630006000011234567890189";
const FRAUD = "FR7610107001011234567890129";

function mockInvoice(iban: string | null, metadata: unknown = null) {
  prismaMock.supplierInvoice.findFirst.mockResolvedValue({
    id: "inv-2",
    supplierIbanEncrypted: iban ? `enc:${iban}` : null,
    supplierSiret: "123 456 789 00012",
    supplierName: "Plomberie Martin",
    aiRawMetadata: metadata,
  } as never);
}

describe("checkSupplierInvoiceIban", () => {
  beforeEach(() => {
    prismaMock.supplierInvoice.findMany.mockResolvedValue([
      { supplierIbanEncrypted: `enc:${KNOWN}`, supplierSiret: "12345678900012" },
    ] as never);
  });

  it("signale un IBAN différent de celui des factures validées du même fournisseur", async () => {
    mockInvoice(FRAUD);
    const check = await checkSupplierInvoiceIban("soc-1", "inv-2");

    expect(check.status).toBe("MISMATCH");
    expect(check.acknowledged).toBe(false);
    expect(check.knownMasked).toEqual([maskIban(KNOWN)]);
    expect(check.currentMasked).not.toContain("1234567890");
    expect(prismaMock.supplierInvoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ societyId: "soc-1", status: { in: ["VALIDATED", "PAID"] }, id: { not: "inv-2" } }),
      })
    );
    expect(await assertSupplierIbanCleared("soc-1", "inv-2")).toMatch(/diffère/);
  });

  it("accepte le même IBAN (espaces et casse ignorés)", async () => {
    mockInvoice("fr76 3000 6000 0112 3456 7890 189");
    expect((await checkSupplierInvoiceIban("soc-1", "inv-2")).status).toBe("MATCH");
    expect(await assertSupplierIbanCleared("soc-1", "inv-2")).toBeNull();
  });

  it("ne bloque pas un premier IBAN pour ce fournisseur", async () => {
    prismaMock.supplierInvoice.findMany.mockResolvedValue([]);
    mockInvoice(FRAUD);
    expect((await checkSupplierInvoiceIban("soc-1", "inv-2")).status).toBe("NEW");
    expect(await assertSupplierIbanCleared("soc-1", "inv-2")).toBeNull();
  });

  it("débloque après confirmation de CET IBAN uniquement", async () => {
    mockInvoice(FRAUD, { ibanCheck: { acknowledgedFingerprint: ibanFingerprint("inv-2", FRAUD) } });
    expect(await assertSupplierIbanCleared("soc-1", "inv-2")).toBeNull();

    // Confirmation d'un autre IBAN : périmée
    mockInvoice(FRAUD, { ibanCheck: { acknowledgedFingerprint: ibanFingerprint("inv-2", "FR7600000000000000000000000") } });
    expect(await assertSupplierIbanCleared("soc-1", "inv-2")).toMatch(/diffère/);
  });
});

describe("acknowledgeSupplierInvoiceIban", () => {
  it("enregistre l'empreinte de l'IBAN courant sans écraser les métadonnées", async () => {
    mockInvoice(FRAUD, { supplierName: "x" });
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 1 });

    expect(await acknowledgeSupplierInvoiceIban("soc-1", "inv-2", "user-1")).toBe(true);
    const call = prismaMock.supplierInvoice.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: "inv-2", societyId: "soc-1", supplierIbanEncrypted: `enc:${FRAUD}` });
    expect(call.data.aiRawMetadata).toMatchObject({
      supplierName: "x",
      ibanCheck: { acknowledgedFingerprint: ibanFingerprint("inv-2", FRAUD), acknowledgedBy: "user-1" },
    });
  });
});
