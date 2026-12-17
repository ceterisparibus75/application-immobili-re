// Comptes rendus d'agence et rapprochement bancaire : le virement de l'agence
// pour un compte rendu réparti entre titulaires se rapproche en une fois des
// règlements du compte rendu ; la part retenue par l'agence n'entre jamais
// dans un rapprochement. Prisma simulé ; rejoué sur PostgreSQL (CLAUDE.md,
// « Comptes rendus d'agence »).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/quittance", () => ({ generateAndSendQuittance: vi.fn().mockResolvedValue({ success: true }) }));

import {
  autoReconcile,
  getBankReconciliationSuggestions,
  getUnreconciledPayments,
  manualReconcile,
} from "./bank-reconciliation";

/* eslint-disable @typescript-eslint/no-explicit-any */

const SOCIETY_ID = "society-1";
const ACCOUNT_ID = "caccount01";
const TX_ID = "ctransact01";
const LEASE_ID = "clease0001";

const transaction = (overrides: Record<string, unknown> = {}) => ({
  id: TX_ID,
  bankAccountId: ACCOUNT_ID,
  isReconciled: false,
  amount: 1056,
  transactionDate: new Date("2025-02-05"),
  reference: "VIR AGENCE 0225",
  label: "Virement agence",
  category: null,
  journalEntryId: null,
  bankAccount: { id: ACCOUNT_ID, bankName: "Banque", accountName: "Compte" },
  ...overrides,
});

/** Règlements des deux factures d'un compte rendu réparti (15/31 et 16/31). */
const reportPayment = (id: string, invoiceId: string, amount: number, fee: number, overrides: Record<string, unknown> = {}) => ({
  id,
  amount,
  paidAt: new Date("2025-02-01"),
  isReconciled: false,
  collectedByAgency: false,
  method: "Virement agence",
  reference: "CRG janvier 2025 - janvier 2025",
  invoiceId,
  invoice: { id: invoiceId, leaseId: LEASE_ID, isThirdPartyManaged: true, expectedNetAmount: amount, managementFeeTTC: fee },
  ...overrides,
});

let payments: Record<string, any>;
let reconciliations: any[];

beforeEach(() => {
  mockAuthSession(UserRole.COMPTABLE, SOCIETY_ID);
  payments = {
    cpayA: reportPayment("cpayA", "cinvA", 510.97, 69.68),
    cpayB: reportPayment("cpayB", "cinvB", 545.03, 74.32),
  };
  reconciliations = [];
  prismaMock.bankAccount.findFirst.mockResolvedValue({ id: ACCOUNT_ID, societyId: SOCIETY_ID } as never);
  prismaMock.bankTransaction.findMany.mockResolvedValue([transaction()] as never);
  prismaMock.payment.findMany.mockImplementation((async () => Object.values(payments)) as any);
  prismaMock.$queryRaw.mockResolvedValue([{ id: TX_ID }] as never);
  prismaMock.bankTransaction.findFirst.mockResolvedValue(transaction() as never);
  prismaMock.bankReconciliation.aggregate.mockImplementation((async () => ({
    _sum: { amount: reconciliations.reduce((s, r) => s + r.amount, 0) || null },
  })) as any);
  prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([] as never);
  prismaMock.payment.updateMany.mockImplementation((async ({ where }: any) => {
    const p = payments[where.id];
    if (!p || p.isReconciled || p.collectedByAgency) return { count: 0 };
    p.isReconciled = true;
    return { count: 1 };
  }) as any);
  prismaMock.journalEntry.findFirst.mockResolvedValue(null as never);
  prismaMock.bankReconciliation.create.mockImplementation((async ({ data }: any) => {
    reconciliations.push(data);
    return data;
  }) as any);
  prismaMock.accountingAccount.upsert.mockImplementation((async ({ create }: any) => ({ id: `account-${create.code}`, ...create })) as any);
  prismaMock.journalEntry.create.mockResolvedValue({ id: "cjournal01" } as never);
  prismaMock.$transaction.mockImplementation((async (fnOrQueries: any) =>
    Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)) as any);
});

describe("Rapprochement automatique — règlements d'un même compte rendu", () => {
  it("rapproche ensemble les règlements dont la somme égale le virement, une écriture avec les honoraires de toutes les factures", async () => {
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success, r.error).toBe(true);
    expect(r.data?.matched).toBe(1);
    expect(reconciliations.map((x) => [x.paymentId, x.amount])).toEqual([["cpayA", 510.97], ["cpayB", 545.03]]);
    expect(payments.cpayA.isReconciled && payments.cpayB.isReconciled).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledTimes(1);
    const lines = (prismaMock.journalEntry.create.mock.calls[0]![0] as any).data.lines.create;
    expect(lines.map((l: any) => [l.accountId.replace(/^account-/, "").slice(0, 3), l.debit, l.credit])).toEqual([
      ["512", 1056, 0],
      ["622", 144, 0],
      ["411", 0, 1200],
    ]);
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: true, journalEntryId: "cjournal01" },
    });
  });

  it("verrouille la transaction bancaire, puis les règlements, puis l'exercice", async () => {
    const order: string[] = [];
    prismaMock.$queryRaw.mockImplementation((async (q: any) => {
      const sql = String(q?.strings?.join("?") ?? q);
      order.push(sql.includes("BankTransaction") ? "transaction" : sql.includes("FiscalYear") ? "exercice" : "autre");
      return [{ id: TX_ID }];
    }) as any);
    const update = prismaMock.payment.updateMany.getMockImplementation()!;
    prismaMock.payment.updateMany.mockImplementation((async (args: any) => {
      order.push("règlement");
      return update(args);
    }) as any);
    await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    // Transaction bancaire, puis règlements, puis exercice (FOR SHARE) de l'écriture.
    expect(order).toEqual(["transaction", "règlement", "règlement", "exercice"]);
  });

  it("deux comptes rendus de même somme : ambigu, rien n'est rapproché", async () => {
    payments.cpayC = reportPayment("cpayC", "cinvC", 510.97, 69.68, { reference: "CRG février 2025 - février 2025" });
    payments.cpayD = reportPayment("cpayD", "cinvD", 545.03, 74.32, { reference: "CRG février 2025 - février 2025" });
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.data?.matched).toBe(0);
    expect(reconciliations).toHaveLength(0);
  });

  it("un règlement modifié entre-temps : le groupe est écarté en entier, sans erreur", async () => {
    prismaMock.payment.updateMany.mockImplementation((async ({ where }: any) => ({ count: where.id === "cpayB" ? 0 : 1 })) as any);
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success, r.error).toBe(true);
    expect(r.data?.matched).toBe(0);
    expect(prismaMock.bankReconciliation.create).not.toHaveBeenCalled();
  });

  it("la liste des règlements à rapprocher exclut la part retenue par l'agence", async () => {
    await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    const where = (prismaMock.payment.findMany.mock.calls[0]![0] as any).where;
    expect(where).toMatchObject({ isReconciled: false, collectedByAgency: false });
  });
});

describe("Part retenue par l'agence — jamais rapprochée", () => {
  it("le rapprochement manuel la refuse", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(transaction({ amount: 144 }) as never);
    prismaMock.payment.findFirst.mockResolvedValue(
      reportPayment("cpayagence1", "cinvA", 144, 144, { collectedByAgency: true, method: "Encaissé par l'agence" }) as never,
    );
    const r = await manualReconcile(SOCIETY_ID, { transactionId: TX_ID, paymentId: "cpayagence1" } as never);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/part retenue par l'agence/);
    expect(prismaMock.bankReconciliation.create).not.toHaveBeenCalled();
  });

  it("les listes de règlements à rapprocher et les suggestions l'excluent", async () => {
    prismaMock.payment.findMany.mockResolvedValue([] as never);
    await getUnreconciledPayments(SOCIETY_ID);
    expect((prismaMock.payment.findMany.mock.calls.at(-1)![0] as any).where).toMatchObject({ collectedByAgency: false });
    prismaMock.payment.findMany.mockClear();
    prismaMock.bankTransaction.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    await getBankReconciliationSuggestions(SOCIETY_ID, ACCOUNT_ID).catch(() => undefined);
    for (const call of prismaMock.payment.findMany.mock.calls) {
      expect((call[0] as any).where).toMatchObject({ collectedByAgency: false });
    }
    expect(prismaMock.payment.findMany).toHaveBeenCalled();
  });
});
