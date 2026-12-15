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

  it("un avoir émis sur une facture annulée ne crée pas de crédit fantôme", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "inv-1", tenantId: "t-1", totalTTC: 500, invoiceType: "APPEL_LOYER", creditNoteFor: null, payments: [] },
      // Avoir de l'ancien flux « annuler » : sa facture d'origine est ANNULEE (exclue).
      { id: "av-1", tenantId: "t-1", totalTTC: -800, invoiceType: "AVOIR", creditNoteFor: { status: "ANNULEE" }, payments: [] },
      // Avoir normal : sa facture d'origine reste comptée, l'avoir aussi.
      { id: "av-2", tenantId: "t-1", totalTTC: -100, invoiceType: "AVOIR", creditNoteFor: { status: "PAYE" }, payments: [] },
    ] as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([] as never);
    prismaMock.bankReconciliation.findMany.mockResolvedValue([] as never);

    expect((await computeTenantBalances("society-1", ["t-1"])).get("t-1")).toBe(400);
    expect(await computeInvoicePreviousBalance("society-1", "t-1")).toBe(400);
  });
});

it("une ventilation de 1 500 € entre deux factures ne déduit pas le paiement courant deux fois", async () => {
  const invoices = [
    { id: "A", totalTTC: 1000, invoiceType: "APPEL_LOYER", payments: [{ id: "pa", amount: 1000 }] },
    { id: "B", totalTTC: 500, invoiceType: "APPEL_LOYER", payments: [{ id: "pb", amount: 500 }] },
  ];
  prismaMock.invoice.findMany.mockResolvedValue(invoices as never);
  prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([]);
  prismaMock.bankReconciliation.findMany.mockResolvedValue([
    { paymentId: "pa", transactionId: "v", amount: 1000, transaction: { id: "v", amount: 1500 }, payment: { invoiceId: "A", invoice: { tenantId: "t" } } },
    { paymentId: "pb", transactionId: "v", amount: 500, transaction: { id: "v", amount: 1500 }, payment: { invoiceId: "B", invoice: { tenantId: "t" } } },
  ] as never);
  const previous = await computeInvoicePreviousBalance("s", "t", { excludeInvoiceId: "A" });
  expect(prismaMock.invoice.findMany.mock.calls[0][0]?.where?.id).toBeUndefined();
  expect(previous).toBe(0);
});
