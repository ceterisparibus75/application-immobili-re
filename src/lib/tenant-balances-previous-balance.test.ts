import { describe, it, expect } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

import { resolveInvoicePreviousBalance } from "./tenant-balances";

describe("resolveInvoicePreviousBalance", () => {
  it("reprend le solde figé au premier envoi sans recalculer", async () => {
    const balance = await resolveInvoicePreviousBalance("society-1", {
      id: "inv-1",
      tenantId: "tenant-1",
      previousBalanceSnapshot: 450.5,
    });
    expect(balance).toBe(450.5);
    expect(prismaMock.invoice.findMany).not.toHaveBeenCalled();
  });

  it("conserve un solde figé à zéro", async () => {
    const balance = await resolveInvoicePreviousBalance("society-1", {
      id: "inv-1",
      tenantId: "tenant-1",
      previousBalanceSnapshot: 0,
    });
    expect(balance).toBe(0);
    expect(prismaMock.invoice.findMany).not.toHaveBeenCalled();
  });

  it("sans solde figé, recalcule le solde du compte locataire du jour", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([] as never);
    const balance = await resolveInvoicePreviousBalance("society-1", {
      id: "inv-1",
      tenantId: "tenant-1",
      previousBalanceSnapshot: null,
    });
    expect(balance).toBe(0);
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ societyId: "society-1", tenantId: "tenant-1" }),
      }),
    );
  });
});
