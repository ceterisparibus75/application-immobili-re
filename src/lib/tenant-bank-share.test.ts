import { describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import {
  computeBankTransactionShares,
  reportTransactionIdsOf,
  tenantShareOfTransaction,
  unallocatedAmount,
} from "@/lib/tenant-bank-share";
import { computeInvoicePreviousBalance, computeTenantBalances } from "@/lib/tenant-balances";

describe("part d'un virement par locataire (A02)", () => {
  it("un virement de 1 000 € réparti 600 € / 400 € n'est compté que pour sa part chez chacun", () => {
    const shares = computeBankTransactionShares(
      [{ id: "v", amount: 1000 }],
      [
        { transactionId: "v", amount: 600, tenantId: "A" },
        { transactionId: "v", amount: 400, tenantId: "B" },
      ],
      [],
    );
    const share = shares.get("v")!;
    expect(tenantShareOfTransaction(share, "A")).toBe(600);
    expect(tenantShareOfTransaction(share, "B")).toBe(400);
  });

  it("le surplus non affecté revient au seul bénéficiaire, et à personne s'ils sont plusieurs", () => {
    const sole = computeBankTransactionShares(
      [{ id: "v", amount: 1000 }],
      [{ transactionId: "v", amount: 600, tenantId: "A" }],
      [],
    ).get("v")!;
    expect(tenantShareOfTransaction(sole, "A")).toBe(1000);

    const shared = computeBankTransactionShares(
      [{ id: "v", amount: 1000 }],
      [
        { transactionId: "v", amount: 500, tenantId: "A" },
        { transactionId: "v", amount: 300, tenantId: "B" },
      ],
      [],
    ).get("v")!;
    expect(unallocatedAmount(shared)).toBe(200);
    expect(tenantShareOfTransaction(shared, "A")).toBe(500);
    expect(tenantShareOfTransaction(shared, "B")).toBe(300);
  });

  it("une reprise débitrice rapprochée compte dans la part ; une reprise créditrice consomme sans doubler", () => {
    const share = computeBankTransactionShares(
      [{ id: "v", amount: 1000 }],
      [{ transactionId: "v", amount: 600, tenantId: "A" }],
      [
        { transactionId: "v", amount: 300, tenantId: "A" },
        { transactionId: "v", amount: -100, tenantId: "B" },
      ],
    ).get("v")!;
    expect(share.consumed).toBe(1000);
    expect(tenantShareOfTransaction(share, "A")).toBe(900);
    // Le crédit de B est porté par sa reprise (−100), pas par le virement.
    expect(tenantShareOfTransaction(share, "B")).toBe(0);
  });

  it("computeTenantBalances : A à 0 € et B à 0 € après ventilation 600 € / 400 € en deux opérations", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "fa", tenantId: "A", totalTTC: 600, invoiceType: "APPEL_LOYER", payments: [{ id: "pa", amount: 600, method: "virement", reference: "VIR" }] },
      { id: "fb", tenantId: "B", totalTTC: 400, invoiceType: "APPEL_LOYER", payments: [{ id: "pb", amount: 400, method: "virement", reference: "VIR" }] },
    ] as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([] as never);
    const rows = [
      { paymentId: "pa", transactionId: "v", amount: 600, transaction: { id: "v", amount: 1000, reference: "VIR" }, payment: { invoiceId: "fa", invoice: { tenantId: "A" } } },
      { paymentId: "pb", transactionId: "v", amount: 400, transaction: { id: "v", amount: 1000, reference: "VIR" }, payment: { invoiceId: "fb", invoice: { tenantId: "B" } } },
    ];
    prismaMock.bankReconciliation.findMany.mockResolvedValue(rows as never);

    const balances = await computeTenantBalances("s", ["A", "B"]);
    expect(balances.get("A")).toBe(0);
    expect(balances.get("B")).toBe(0);
  });

  it("computeInvoicePreviousBalance : le solde du locataire B ne retient que ses 400 €", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "fb", totalTTC: 400, invoiceType: "APPEL_LOYER", payments: [{ id: "pb", amount: 400, method: "virement", reference: "VIR" }] },
    ] as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([] as never);
    prismaMock.bankReconciliation.findMany.mockImplementation((async (args: { where: { transactionId?: unknown } }) =>
      args.where.transactionId
        ? [
            { transactionId: "v", amount: 600, payment: { invoice: { tenantId: "A" } } },
            { transactionId: "v", amount: 400, payment: { invoice: { tenantId: "B" } } },
          ]
        : [{ paymentId: "pb", amount: 400, transaction: { id: "v", amount: 1000, reference: "VIR" } }]) as never);

    expect(await computeInvoicePreviousBalance("s", "B")).toBe(0);
  });
});

describe("centime d'arrondi d'un virement d'agence (comptes rendus)", () => {
  it("un centime en trop sur un virement de comptes rendus n'est pas un trop-perçu du locataire", () => {
    const report = computeBankTransactionShares(
      [{ id: "v", amount: 856.01 }],
      [{ transactionId: "v", amount: 856, tenantId: "A" }],
      [],
      new Set(["v"]),
    ).get("v")!;
    expect(unallocatedAmount(report)).toBe(0);
    expect(tenantShareOfTransaction(report, "A")).toBe(856);
  });

  it("hors comptes rendus, ou au-delà d'un centime : le reste revient au seul bénéficiaire", () => {
    const other = computeBankTransactionShares(
      [{ id: "v", amount: 856.01 }],
      [{ transactionId: "v", amount: 856, tenantId: "A" }],
      [],
    ).get("v")!;
    expect(tenantShareOfTransaction(other, "A")).toBe(856.01);
    const big = computeBankTransactionShares(
      [{ id: "v", amount: 856.02 }],
      [{ transactionId: "v", amount: 856, tenantId: "A" }],
      [],
      new Set(["v"]),
    ).get("v")!;
    expect(tenantShareOfTransaction(big, "A")).toBe(856.02);
  });
});

describe("virements de comptes rendus seulement (reportTransactionIdsOf)", () => {
  it("encaissements par l'agence de la société seulement ; un virement mêlé à une autre facture n'en est pas un", async () => {
    prismaMock.journalEntry.findMany.mockResolvedValue([{ reference: "invoice:cr1:agence" }] as never);
    const ids = await reportTransactionIdsOf(prismaMock, "society-1", [
      { transactionId: "v1", invoiceId: "cr1" },
      { transactionId: "v2", invoiceId: "cr1" },
      { transactionId: "v2", invoiceId: "fac2" },
      { transactionId: "v3", invoiceId: null },
    ]);
    expect([...ids]).toEqual(["v1"]);
    expect(prismaMock.journalEntry.findMany).toHaveBeenCalledWith({
      where: { societyId: "society-1", reference: { in: ["invoice:cr1:agence", "invoice:fac2:agence"] } },
      select: { reference: true },
    });
  });
});
