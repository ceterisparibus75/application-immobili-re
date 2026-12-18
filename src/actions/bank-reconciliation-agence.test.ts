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
  manualReconcileGroup,
  unreconcile,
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
  it("rapproche ensemble les règlements dont la somme égale le virement, une écriture sans honoraires (« Honoraires à la fin »)", async () => {
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success, r.error).toBe(true);
    expect(r.data?.matched).toBe(1);
    expect(reconciliations.map((x) => [x.paymentId, x.amount])).toEqual([["cpayA", 510.97], ["cpayB", 545.03]]);
    expect(payments.cpayA.isReconciled && payments.cpayB.isReconciled).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledTimes(1);
    const lines = (prismaMock.journalEntry.create.mock.calls[0]![0] as any).data.lines.create;
    expect(lines.map((l: any) => [l.accountId.replace(/^account-/, "").slice(0, 3), l.debit, l.credit])).toEqual([
      ["512", 1056, 0],
      ["411", 0, 1056],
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

describe("Compte rendu confirmé : le virement de l'agence solde le compte 467 de l'agence", () => {
  it("factures du compte rendu déjà encaissées par l'agence : 512 / 467 du net, honoraires passés à la confirmation", async () => {
    prismaMock.journalEntry.findMany.mockImplementation((async ({ where }: any) =>
      where.reference.in.map((reference: string) => ({ reference }))) as any);
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success, r.error).toBe(true);
    const lines = (prismaMock.journalEntry.create.mock.calls[0]![0] as any).data.lines.create;
    expect(lines.map((l: any) => [l.accountId.replace(/^account-/, ""), l.debit, l.credit])).toEqual([
      [expect.stringMatching(/^512/), 1056, 0],
      ["467100", 0, 1056],
    ]);
    expect((prismaMock.journalEntry.findMany.mock.calls[0]![0] as any).where.reference.in).toEqual([
      "invoice:cinvA:agence",
      "invoice:cinvB:agence",
    ]);
  });

  it("compatibilité : compte rendu confirmé avant la décision (encaissement sans 622), le virement passe encore ses honoraires, une fois", async () => {
    // Encaissements par l'agence trouvés, mais aucun ne porte de 622.
    prismaMock.journalEntry.findMany.mockImplementation((async ({ where }: any) =>
      where.lines ? [] : where.reference.in.map((reference: string) => ({ reference }))) as any);
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success, r.error).toBe(true);
    const lines = (prismaMock.journalEntry.create.mock.calls[0]![0] as any).data.lines.create;
    expect(lines.map((l: any) => [l.accountId.replace(/^account-/, ""), l.debit, l.credit])).toEqual([
      [expect.stringMatching(/^512/), 1056, 0],
      ["622", 144, 0],
      ["467100", 0, 1200],
    ]);
    const legacyQuery = prismaMock.journalEntry.findMany.mock.calls.find((c: any) => c[0].where.lines)![0] as any;
    expect(legacyQuery.where).toMatchObject({ societyId: SOCIETY_ID, lines: { some: { account: { code: { startsWith: "622" } } } } });
  });
});

describe("Net d'un compte rendu ajusté d'un centime par l'arrondi", () => {
  // Relevé 1 000,00 / 855,99 / 144,00 : net attendu 856,00, virement réel 855,99.
  beforeEach(() => {
    payments = { cpaynet0001: reportPayment("cpaynet0001", "cinvN", 856, 144, { paidAt: new Date("2025-01-01"), reference: "CRG janvier 2025" }) };
    prismaMock.bankTransaction.findMany.mockResolvedValue([transaction({ amount: 855.99, reference: null })] as never);
    prismaMock.bankTransaction.findFirst.mockResolvedValue(transaction({ amount: 855.99, reference: null }) as never);
    prismaMock.journalEntry.findMany.mockImplementation((async ({ where }: any) =>
      where.reference.in.map((reference: string) => ({ reference }))) as any);
  });
  const bankLines = () => (prismaMock.journalEntry.create.mock.calls[0]![0] as any).data.lines.create
    .map((l: any) => [l.accountId.replace(/^account-/, "").replace(/^512.*/, "512"), l.debit, l.credit]);

  it("rapprochement automatique toléré à un centime ; 467 soldé du net ajusté, centime manquant en 658", async () => {
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success, r.error).toBe(true);
    expect(r.data?.matched).toBe(1);
    expect(reconciliations.map((x) => x.amount)).toEqual([856]);
    expect(bankLines()).toEqual([
      ["512", 855.99, 0],
      ["658", 0.01, 0],
      ["467100", 0, 856],
    ]);
  });

  it("rapprochement manuel toléré à un centime, pas au-delà", async () => {
    prismaMock.payment.findFirst.mockResolvedValue(payments.cpaynet0001 as never);
    const ok = await manualReconcile(SOCIETY_ID, { transactionId: TX_ID, paymentId: "cpaynet0001" });
    expect(ok.success, ok.error).toBe(true);
    expect(bankLines()).toContainEqual(["467100", 0, 856]);

    prismaMock.bankTransaction.findFirst.mockResolvedValue(transaction({ amount: 855.98, reference: null }) as never);
    const ko = await manualReconcile(SOCIETY_ID, { transactionId: TX_ID, paymentId: "cpaynet0001" });
    expect(ko.success).toBe(false);
    expect(ko.error).toMatch(/ne correspond pas/);
  });

  it("virement d'un centime en trop : le centime passe au 758", async () => {
    prismaMock.bankTransaction.findMany.mockResolvedValue([transaction({ amount: 856.01, reference: null })] as never);
    prismaMock.bankTransaction.findFirst.mockResolvedValue(transaction({ amount: 856.01, reference: null }) as never);
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success, r.error).toBe(true);
    expect(bankLines()).toEqual([
      ["512", 856.01, 0],
      ["758", 0, 0.01],
      ["467100", 0, 856],
    ]);
  });
});

describe("Honoraires à la fin : jamais portés par une écriture de banque", () => {
  it("virement partiel d'une facture de la facturation en gestion de tiers : 512 / 411 du virement, ni 622 ni 44566", async () => {
    payments = { cpaysecond: reportPayment("cpaysecond", "cinvP", 556, 144, { reference: null, paidAt: new Date("2025-02-05") }) };
    payments.cpaysecond.invoice.expectedNetAmount = 1056;
    prismaMock.bankTransaction.findMany.mockResolvedValue([transaction({ amount: 556, reference: null })] as never);
    prismaMock.bankTransaction.findFirst.mockResolvedValue(transaction({ amount: 556, reference: null }) as never);
    prismaMock.journalEntry.findMany.mockResolvedValue([] as never); // facture de la facturation
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success, r.error).toBe(true);
    expect(r.data?.matched).toBe(1);
    const lines = (prismaMock.journalEntry.create.mock.calls[0]![0] as any).data.lines.create
      .map((l: any) => [l.accountId.replace(/^account-/, "").replace(/^512.*/, "512"), l.debit, l.credit]);
    expect(lines).toEqual([["512", 556, 0], ["411000", 0, 556]]);
  });
});

describe("Rapprochement manuel de plusieurs règlements avec un seul virement", () => {
  beforeEach(() => {
    // Un virement de l'agence pour deux baux différents (aucun groupe automatique).
    payments = {
      cpayA: reportPayment("cpayA", "cinvA", 1056, 144, { reference: "CRG janvier 2025 - janvier 2025" }),
      cpayB: reportPayment("cpayB", "cinvB", 1056, 144, {
        reference: "CRG janvier 2025 - janvier 2025",
        invoice: { id: "cinvB", leaseId: "clease0002", isThirdPartyManaged: true, expectedNetAmount: 1056, managementFeeTTC: 144 },
      }),
    };
    prismaMock.bankTransaction.findFirst.mockResolvedValue(transaction({ amount: 2112 }) as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([transaction({ amount: 2112 })] as never);
  });

  it("la passe automatique ne rapproche pas un virement pour deux baux", async () => {
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.data?.matched).toBe(0);
  });

  it("les règlements cochés dont la somme égale le virement sont rapprochés ensemble, en une écriture", async () => {
    const r = await manualReconcileGroup(SOCIETY_ID, { transactionId: TX_ID, paymentIds: ["cpayA", "cpayB"] });
    expect(r.success, r.error).toBe(true);
    expect(r.data?.reconciled).toBe(2);
    expect(reconciliations.map((x) => [x.paymentId, x.amount, x.notes])).toEqual([
      ["cpayA", 1056, "Rapprochement groupé de plusieurs règlements"],
      ["cpayB", 1056, "Rapprochement groupé de plusieurs règlements"],
    ]);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: true, journalEntryId: "cjournal01" },
    });
  });

  it("refuse une somme différente du virement, la part de l'agence, un seul règlement", async () => {
    payments.cpayB.amount = 1000;
    let r = await manualReconcileGroup(SOCIETY_ID, { transactionId: TX_ID, paymentIds: ["cpayA", "cpayB"] });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/ne correspond pas au montant du virement/);

    payments.cpayB = reportPayment("cpayB", "cinvB", 1056, 144, { collectedByAgency: true });
    r = await manualReconcileGroup(SOCIETY_ID, { transactionId: TX_ID, paymentIds: ["cpayA", "cpayB"] });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/part retenue par l'agence/);

    r = await manualReconcileGroup(SOCIETY_ID, { transactionId: TX_ID, paymentIds: ["cpayA"] });
    expect(r.success).toBe(false);
    expect(prismaMock.bankReconciliation.create).not.toHaveBeenCalled();
  });

  it("transaction déjà affectée en partie : refus sous verrou, rien n'est écrit", async () => {
    reconciliations.push({ amount: 100 });
    const r = await manualReconcileGroup(SOCIETY_ID, { transactionId: TX_ID, paymentIds: ["cpayA", "cpayB"] });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/déjà affectée en partie/);
    expect(prismaMock.bankReconciliation.create).not.toHaveBeenCalled();
  });
});

describe("Annulation d'un rapprochement groupé", () => {
  it("annule tout le groupe : les règlements redeviennent à rapprocher ensemble", async () => {
    prismaMock.bankReconciliation.findFirst.mockResolvedValue({
      id: "crecA",
      transactionId: TX_ID,
      paymentId: "cpayA",
      amount: 510.97,
      notes: "Rapprochement groupé de plusieurs règlements",
      transaction: { id: TX_ID, journalEntryId: null, journalEntry: null, reconciliations: [{ id: "crecA" }, { id: "crecB" }] },
      payment: {
        id: "cpayA",
        createdAt: new Date("2025-02-01"),
        notes: null,
        invoice: { id: "cinvA", tenantId: "t1", status: "PAYE", totalTTC: 580.65, dueDate: new Date("2025-02-01"), sentAt: null, isThirdPartyManaged: true, expectedNetAmount: 510.97, creditNotes: [] },
        reconciliations: [{ id: "crecA" }],
      },
    } as never);
    prismaMock.bankReconciliation.findMany.mockResolvedValue([
      { id: "crecA", paymentId: "cpayA" },
      { id: "crecB", paymentId: "cpayB" },
    ] as never);
    prismaMock.bankReconciliation.aggregate.mockResolvedValue({ _sum: { amount: null } } as never);
    prismaMock.tenantBalanceAdjustment.deleteMany.mockResolvedValue({ count: 0 } as never);
    const r = await unreconcile(SOCIETY_ID, "crecA");
    expect(r.success, r.error).toBe(true);
    expect(prismaMock.bankReconciliation.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["crecA", "crecB"] } } });
    expect(prismaMock.payment.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["cpayA", "cpayB"] } },
      data: { isReconciled: false },
    });
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: false, journalEntryId: null },
    });
  });
});
