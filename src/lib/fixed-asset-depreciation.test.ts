import { describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import {
  depreciationEntryDiffers,
  isFixedAssetExited,
  releaseDepreciationLinesForEntries,
  supplierInvoiceAllocationError,
  supplierInvoiceImmobilizedCents,
} from "./fixed-asset-depreciation";

describe("releaseDepreciationLinesForEntries (A118)", () => {
  it("remet la dotation à PLANNED, détache l'écriture et repasse l'immobilisation à ACTIVE", async () => {
    prismaMock.fixedAssetDepreciationLine.findMany.mockResolvedValue([
      { id: "line-2026", fixedAssetId: "asset-1" },
    ] as never);

    const released = await releaseDepreciationLinesForEntries(prismaMock, ["entry-1"]);

    expect(released).toBe(1);
    expect(prismaMock.fixedAssetDepreciationLine.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["line-2026"] } },
      data: { status: "PLANNED", journalEntryId: null },
    });
    expect(prismaMock.fixedAsset.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["asset-1"] }, status: "FULLY_DEPRECIATED" },
      data: { status: "ACTIVE" },
    });
  });

  it("ne touche à rien si l'écriture n'est liée à aucune dotation", async () => {
    prismaMock.fixedAssetDepreciationLine.findMany.mockResolvedValue([] as never);

    expect(await releaseDepreciationLinesForEntries(prismaMock, ["entry-1"])).toBe(0);
    expect(prismaMock.fixedAssetDepreciationLine.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.fixedAsset.updateMany).not.toHaveBeenCalled();
  });
});

describe("releaseDepreciationLinesForEntries — verrou de l'immobilisation (relecture A363)", () => {
  it("verrouille les immobilisations (triées, FOR UPDATE) après les dotations et avant de les repasser ACTIVE", async () => {
    prismaMock.fixedAssetDepreciationLine.findMany.mockResolvedValue([
      { id: "l2", fixedAssetId: "asset-b" },
      { id: "l1", fixedAssetId: "asset-a" },
    ] as never);
    await releaseDepreciationLinesForEntries(prismaMock, ["entry-1"]);
    const lockIndex = prismaMock.$queryRaw.mock.calls.findIndex((call) => {
      const q = call[0] as unknown as { sql?: string; strings?: string[] } | string[];
      const sql = Array.isArray(q) ? q.join("?") : q.sql ?? q.strings?.join("?") ?? "";
      return sql.includes('FROM "FixedAsset"') && sql.includes("FOR UPDATE") && sql.includes('ORDER BY "id"');
    });
    expect(lockIndex).toBeGreaterThanOrEqual(0);
    const lockOrder = prismaMock.$queryRaw.mock.invocationCallOrder[lockIndex];
    expect(prismaMock.fixedAssetDepreciationLine.updateMany.mock.invocationCallOrder[0]).toBeLessThan(lockOrder);
    expect(lockOrder).toBeLessThan(prismaMock.fixedAsset.updateMany.mock.invocationCallOrder[0]);
    expect(prismaMock.fixedAsset.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["asset-a", "asset-b"] }, status: "FULLY_DEPRECIATED" },
      data: { status: "ACTIVE" },
    });
  });
});

describe("depreciationEntryDiffers (A363)", () => {
  const line = { amount: 12000, expenseAccountId: "681", depreciationAccountId: "281" };
  it("accepte l'écriture conforme au plan", () => {
    expect(depreciationEntryDiffers(line, [
      { accountId: "681", debit: 12000, credit: 0 },
      { accountId: "281", debit: 0, credit: 12000 },
    ])).toBe(false);
  });
  it("signale un montant ramené à 1 200 €, un compte changé ou une ligne ajoutée", () => {
    expect(depreciationEntryDiffers(line, [
      { accountId: "681", debit: 1200, credit: 0 },
      { accountId: "281", debit: 0, credit: 1200 },
    ])).toBe(true);
    expect(depreciationEntryDiffers(line, [
      { accountId: "6811", debit: 12000, credit: 0 },
      { accountId: "281", debit: 0, credit: 12000 },
    ])).toBe(true);
    expect(depreciationEntryDiffers(line, [
      { accountId: "681", debit: 12000, credit: 0 },
      { accountId: "281", debit: 0, credit: 12000 },
      { accountId: "471", debit: 10, credit: 10 },
    ])).toBe(true);
  });
  it("compare au centime", () => {
    expect(depreciationEntryDiffers({ ...line, amount: 0.1 + 0.2 }, [
      { accountId: "681", debit: 0.3, credit: 0 },
      { accountId: "281", debit: 0, credit: 0.3 },
    ])).toBe(false);
  });
});

describe("supplierInvoiceImmobilizedCents (A364)", () => {
  it("prend le débit de l'écriture d'achat quand il existe", () => {
    expect(supplierInvoiceImmobilizedCents({ purchaseDebit: 10000, amountHT: 12000, amountVAT: 0, amountTTC: 12000, vatFranchise: false })).toBe(1_000_000);
  });
  it("à défaut : HT pour une société assujettie, TTC en franchise", () => {
    const invoice = { purchaseDebit: null, amountHT: 10000, amountVAT: 2000, amountTTC: 12000 };
    expect(supplierInvoiceImmobilizedCents({ ...invoice, vatFranchise: false })).toBe(1_000_000);
    expect(supplierInvoiceImmobilizedCents({ ...invoice, vatFranchise: true })).toBe(1_200_000);
  });
  it("montants inconnus ou incohérents : null", () => {
    expect(supplierInvoiceImmobilizedCents({ purchaseDebit: null, amountHT: null, amountVAT: null, amountTTC: null, vatFranchise: false })).toBeNull();
    expect(supplierInvoiceImmobilizedCents({ purchaseDebit: null, amountHT: 100, amountVAT: 50, amountTTC: 120, vatFranchise: false })).toBeNull();
  });
});

describe("supplierInvoiceAllocationError (A364)", () => {
  it("refuse un second plan qui dépasse le montant immobilisé, accepte une répartition", () => {
    expect(supplierInvoiceAllocationError({ immobilizedCents: 1_200_000, allocatedCents: 1_200_000, allocatedCount: 1, requestedCents: 1_200_000 }))
      .toContain("il reste 0,00 €");
    expect(supplierInvoiceAllocationError({ immobilizedCents: 1_200_000, allocatedCents: 800_000, allocatedCount: 1, requestedCents: 400_000 })).toBeNull();
    expect(supplierInvoiceAllocationError({ immobilizedCents: 1_200_000, allocatedCents: 0, allocatedCount: 0, requestedCents: 1_200_001 }))
      .toContain("12 000,00 €");
  });
  it("montant inconnu : un seul plan par facture", () => {
    expect(supplierInvoiceAllocationError({ immobilizedCents: null, allocatedCents: 0, allocatedCount: 0, requestedCents: 100 })).toBeNull();
    expect(supplierInvoiceAllocationError({ immobilizedCents: null, allocatedCents: 100, allocatedCount: 1, requestedCents: 100 }))
      .toContain("montant n'est pas renseigné");
  });
});

describe("isFixedAssetExited (A366)", () => {
  it("cédée, mise au rebut ou archivée : sortie", () => {
    expect(isFixedAssetExited("DISPOSED")).toBe(true);
    expect(isFixedAssetExited("ARCHIVED")).toBe(true);
    expect(isFixedAssetExited("ACTIVE")).toBe(false);
    expect(isFixedAssetExited("FULLY_DEPRECIATED")).toBe(false);
  });
});
