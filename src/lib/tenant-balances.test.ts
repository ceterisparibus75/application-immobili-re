// @vitest-environment node
import { describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import * as tenantQueries from "@/actions/tenant-queries";
import { computeInvoicePreviousBalance, computeTenantBalances } from "./tenant-balances";

describe("tenant-balances — hors frontière \"use server\"", () => {
  it("les calculs de solde sans contrôle d'accès ne sont plus exportés comme Server Actions", () => {
    const exported = Object.keys(tenantQueries);
    expect(exported).not.toContain("computeTenantBalances");
    expect(exported).not.toContain("computeInvoicePreviousBalance");
  });

  it("computeTenantBalances filtre par société et additionne factures moins paiements", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "inv-1", tenantId: "t-1", totalTTC: 1000, invoiceType: "APPEL_LOYER", payments: [{ id: "p-1", amount: 400, method: "Chèque", reference: null }] },
    ] as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([] as never);
    prismaMock.bankReconciliation.findMany.mockResolvedValue([] as never);

    const balances = await computeTenantBalances("society-1", ["t-1"]);

    expect(balances.get("t-1")).toBe(600);
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ societyId: "society-1", tenantId: { in: ["t-1"] } }) })
    );
  });

  it("computeInvoicePreviousBalance filtre par société et locataire", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([{ amount: 50, isReconciled: false, reconciledBankTransactionId: null }] as never);

    const balance = await computeInvoicePreviousBalance("society-1", "t-1");

    expect(balance).toBe(50);
    expect(prismaMock.tenantBalanceAdjustment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societyId: "society-1", tenantId: "t-1" } })
    );
  });
});
