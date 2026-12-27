/**
 * Cohérence paiements / rapprochement / comptes locataires / écritures
 * (audit du 17/12/2026, anomalies A01, A03, A04, A05, A07, A08, A09, A10, A20).
 *
 * Concurrence : le mock de `$transaction` exécute les callbacks l'un après
 * l'autre (comme le verrou de ligne `SELECT … FOR UPDATE` le fait en base) et
 * l'état (rapprochements, statut SEPA) est conservé en mémoire. Avant le
 * correctif, les contrôles étaient faits hors transaction : deux demandes
 * lancées ensemble lisaient le même état et passaient toutes les deux.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/after-response", () => ({ runAfterResponse: vi.fn() }));
vi.mock("@/lib/quittance", () => ({ generateAndSendQuittance: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/gocardless-sepa", () => ({
  createSepaMandateForTenant: vi.fn(),
  createPayment: vi.fn().mockResolvedValue({ id: "gc-payment-1" }),
  cancelMandate: vi.fn(),
}));

import { UserRole } from "@/generated/prisma/client";
import { prismaMock } from "@/test/mocks/prisma";
import { mockDraftEntryLocks } from "@/test/draft-entry-locks";
import { mockAuthSession } from "@/test/helpers";
import { createPayment } from "@/lib/gocardless-sepa";
import { triggerSepaPayment } from "./sepa";
import { recordPayment } from "./invoice-lifecycle";
import {
  closeTransactionWithSurplusCredit,
  reconcileTransactionWithAllocations,
  reconcileWithInvoice,
  reconcileWithLoanLine,
  unreconcile,
} from "./bank-reconciliation-mutations";
import { RECONCILIATION_PAYMENT_NOTE, amountMatches } from "./bank-reconciliation-shared";
import { balancedLines } from "@/lib/journal-balance";

const SOCIETY_ID = "society-1";
const TX_ID = "ctx0000001";
const TENANT_A = "ctenanta01";
const TENANT_B = "ctenantb01";
const INVOICE_1 = "cinvoice01";
const INVOICE_2 = "cinvoice02";

/** `$transaction` sérialisé : un seul callback à la fois, comme sous verrou de ligne. */
function serializeTransactions() {
  let chain: Promise<unknown> = Promise.resolve();
  let inTransaction = false;
  prismaMock.$transaction.mockImplementation(((fn: unknown) => {
    if (typeof fn !== "function") return Promise.all(fn as unknown[]);
    const run = chain.then(async () => {
      inTransaction = true;
      try {
        return await (fn as (tx: typeof prismaMock) => Promise<unknown>)(prismaMock);
      } finally {
        inTransaction = false;
      }
    });
    chain = run.catch(() => undefined);
    return run;
  }) as never);
  return { isInTransaction: () => inTransaction };
}

function sqlOf(call: unknown[]): string {
  const strings = call[0] as TemplateStringsArray | string[];
  return Array.isArray(strings) ? strings.join("?") : String(strings);
}

function lockOrder(table: string): number {
  const index = prismaMock.$queryRaw.mock.calls.findIndex((call) => {
    const sql = sqlOf(call);
    return sql.includes(`"${table}"`) && sql.includes("FOR UPDATE");
  });
  return index === -1 ? -1 : prismaMock.$queryRaw.mock.invocationCallOrder[index];
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$queryRaw.mockResolvedValue([] as never);
  prismaMock.accountingAccount.upsert.mockImplementation((async (args: { create: { code: string } }) => ({
    id: `acc-${args.create.code}`,
  })) as never);
  prismaMock.journalEntry.create.mockResolvedValue({ id: "cjournal01" } as never);
});

// ─── A01 ─────────────────────────────────────────────────────────────────────

describe("A01 — deux prélèvements SEPA simultanés sur une facture de 600 €", () => {
  it("un seul prélèvement est transmis à GoCardless ; le second est refusé sous verrou", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE, SOCIETY_ID, { banque: ["write"] });
    serializeTransactions();
    const state: { sepaStatus: string | null } = { sepaStatus: null };
    prismaMock.sepaMandate.findFirst.mockResolvedValue({
      id: "cmandate01", societyId: SOCIETY_ID, tenantId: TENANT_A, gocardlessId: "MD1", status: "ACTIVE",
    } as never);
    prismaMock.invoice.findFirst.mockImplementation((async () => ({
      id: INVOICE_1, societyId: SOCIETY_ID, tenantId: TENANT_A, invoiceNumber: "FAC-1", status: "ENVOYEE",
      invoiceType: "APPEL_LOYER", totalTTC: 600, payments: [], creditNotes: [],
      sepaStatus: state.sepaStatus, sepaPaymentId: null,
    })) as never);
    prismaMock.invoice.update.mockImplementation((async (args: { data: { sepaStatus?: string | null } }) => {
      if (args.data.sepaStatus !== undefined) state.sepaStatus = args.data.sepaStatus;
      return {};
    }) as never);

    const input = { mandateId: "clh3x2z4k0002qh8g7z1y2v3t", invoiceId: "clh3x2z4k0003qh8g7z1y2v3t", amount: 600 };
    const [first, second] = await Promise.all([
      triggerSepaPayment(SOCIETY_ID, input),
      triggerSepaPayment(SOCIETY_ID, input),
    ]);

    expect([first.success, second.success].sort()).toEqual([false, true]);
    expect([first.error, second.error].filter(Boolean)[0]).toMatch(/déjà en cours/);
    expect(createPayment).toHaveBeenCalledTimes(1);
    // Verrou pris avant la relecture de la facture.
    expect(lockOrder("Invoice")).toBeGreaterThan(-1);
    expect(lockOrder("Invoice")).toBeLessThan(prismaMock.invoice.findFirst.mock.invocationCallOrder[0]);
  });
});

// ─── Rapprochement : état en mémoire ─────────────────────────────────────────

type BankState = {
  amount: number;
  reconciliations: Array<{ amount: number; paymentId: string }>;
  adjustments: Array<{ amount: number; tenantId: string; source?: string }>;
  payments: Map<string, number[]>;
};

function installBankState(state: BankState, invoices: Array<{ id: string; tenantId: string; totalTTC: number }>) {
  const tx = () => ({
    id: TX_ID, bankAccountId: "cbank00001", amount: state.amount, transactionDate: new Date("2026-03-02"),
    label: "VIR LOCATAIRES", reference: "VIR-1", category: null, isReconciled: false, journalEntryId: null,
    bankAccount: { id: "cbank00001", bankName: "Banque", accountName: "Courant" },
    reconciliations: state.reconciliations.map((r) => ({ amount: r.amount })),
  });
  const invoiceRow = (i: { id: string; tenantId: string; totalTTC: number }) => ({
    ...i, leaseId: null, invoiceType: "APPEL_LOYER", status: "ENVOYEE", isThirdPartyManaged: false,
    expectedNetAmount: null, managementFeeTTC: null, creditNotes: [],
    payments: (state.payments.get(i.id) ?? []).map((amount) => ({ amount })),
  });
  prismaMock.bankTransaction.findFirst.mockImplementation((async () => tx()) as never);
  prismaMock.bankReconciliation.aggregate.mockImplementation((async () => ({
    _sum: { amount: state.reconciliations.reduce((s, r) => s + r.amount, 0) },
  })) as never);
  prismaMock.tenantBalanceAdjustment.findMany.mockImplementation((async () => state.adjustments) as never);
  prismaMock.invoice.findMany.mockImplementation((async (args: { where: { id: { in: string[] } } }) =>
    invoices.filter((i) => args.where.id.in.includes(i.id)).map(invoiceRow)) as never);
  prismaMock.invoice.findFirst.mockImplementation((async (args: { where: { id: string } }) => {
    const found = invoices.find((i) => i.id === args.where.id);
    return found ? invoiceRow(found) : null;
  }) as never);
  prismaMock.payment.aggregate.mockImplementation((async (args: { where: { invoiceId: string } }) => ({
    _sum: { amount: (state.payments.get(args.where.invoiceId) ?? []).reduce((s, a) => s + a, 0) },
  })) as never);
  let seq = 0;
  prismaMock.payment.create.mockImplementation((async (args: { data: { invoiceId: string; amount: number } }) => {
    const id = `cpay${++seq}`;
    state.payments.set(args.data.invoiceId, [...(state.payments.get(args.data.invoiceId) ?? []), args.data.amount]);
    return { id, ...args.data };
  }) as never);
  prismaMock.bankReconciliation.create.mockImplementation((async (args: { data: { amount: number; paymentId: string } }) => {
    state.reconciliations.push({ amount: args.data.amount, paymentId: args.data.paymentId });
    return { id: `crec${state.reconciliations.length}` };
  }) as never);
}

// ─── A03 ─────────────────────────────────────────────────────────────────────

describe("A03 — deux ventilations simultanées de 600 € sur un virement de 1 000 €", () => {
  it("la seconde est refusée : jamais plus de 1 000 € de paiements", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    const state: BankState = { amount: 1000, reconciliations: [], adjustments: [], payments: new Map() };
    installBankState(state, [
      { id: INVOICE_1, tenantId: TENANT_A, totalTTC: 600 },
      { id: INVOICE_2, tenantId: TENANT_A, totalTTC: 600 },
    ]);

    const results = await Promise.all([
      reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [{ invoiceId: INVOICE_1, amount: 600 }], { creditExcessToTenant: false }),
      reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [{ invoiceId: INVOICE_2, amount: 600 }], { creditExcessToTenant: false }),
    ]);

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => !r.success)?.error).toMatch(/reste disponible du virement/);
    expect(state.reconciliations.reduce((s, r) => s + r.amount, 0)).toBe(600);
    // Verrou de la transaction pris avant celui des factures.
    expect(lockOrder("BankTransaction")).toBeGreaterThan(-1);
    expect(lockOrder("BankTransaction")).toBeLessThan(lockOrder("Invoice"));
  });
});

// ─── A05 ─────────────────────────────────────────────────────────────────────

describe("A05 — une reprise de 400 € déjà rapprochée consomme le virement de 1 000 €", () => {
  it("le rapprochement avec une facture de 1 000 € n'affecte que les 600 € restants", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    const state: BankState = {
      amount: 1000, reconciliations: [], adjustments: [{ amount: 400, tenantId: TENANT_A }], payments: new Map(),
    };
    installBankState(state, [{ id: INVOICE_1, tenantId: TENANT_A, totalTTC: 1000 }]);

    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_1);

    expect(r.success).toBe(true);
    expect(state.payments.get(INVOICE_1)).toEqual([600]);
  });

  it("une ventilation des 1 000 € est refusée", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    const state: BankState = {
      amount: 1000, reconciliations: [], adjustments: [{ amount: 400, tenantId: TENANT_A }], payments: new Map(),
    };
    installBankState(state, [{ id: INVOICE_1, tenantId: TENANT_A, totalTTC: 1000 }]);

    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [{ invoiceId: INVOICE_1, amount: 1000 }]);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/600\.00/);
    expect(state.payments.size).toBe(0);
  });
});

// ─── A07 ─────────────────────────────────────────────────────────────────────

describe("A07 — une ventilation complète crée l'écriture bancaire dans la même opération", () => {
  it("transaction close = écriture BQUE rattachée", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    const state: BankState = { amount: 1000, reconciliations: [], adjustments: [], payments: new Map() };
    installBankState(state, [{ id: INVOICE_1, tenantId: TENANT_A, totalTTC: 1000 }]);

    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [{ invoiceId: INVOICE_1, amount: 1000 }]);

    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledOnce();
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: true, journalEntryId: "cjournal01" },
    });
  });

  it("exercice clôturé : la ventilation échoue entièrement, la transaction n'est pas close", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const { isInTransaction } = serializeTransactions();
    const state: BankState = { amount: 1000, reconciliations: [], adjustments: [], payments: new Map() };
    installBankState(state, [{ id: INVOICE_1, tenantId: TENANT_A, totalTTC: 1000 }]);
    const writesOutside: string[] = [];
    prismaMock.payment.create.mockImplementation((async (args: { data: object }) => {
      if (!isInTransaction()) writesOutside.push("payment");
      return { id: "cpay1", ...args.data };
    }) as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "fy-1", isClosed: true } as never);

    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [{ invoiceId: INVOICE_1, amount: 1000 }]);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/clôturé/);
    expect(writesOutside).toEqual([]);
    expect(prismaMock.bankTransaction.update).not.toHaveBeenCalled();
  });
});

// ─── A08 ─────────────────────────────────────────────────────────────────────

describe("A08 — clôture d'un virement en désignant un locataire", () => {
  function mockClosableTransaction(reconciledTenant: string | null) {
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      id: TX_ID, bankAccountId: "cbank00001", amount: 1000, transactionDate: new Date("2026-03-02"),
      label: "VIR", reference: "VIR-1", category: null, isReconciled: false, journalEntryId: null,
      bankAccount: { id: "cbank00001", bankName: "Banque", accountName: "Courant" },
      reconciliations: reconciledTenant
        ? [{ amount: 600, payment: { invoice: { tenantId: reconciledTenant, leaseId: null, isThirdPartyManaged: false, managementFeeTTC: null } } }]
        : [],
    } as never);
    prismaMock.bankReconciliation.findMany.mockResolvedValue((reconciledTenant ? [{
      transactionId: TX_ID, amount: 600, payment: { invoice: { id: INVOICE_1, tenantId: reconciledTenant, status: "PAYE", invoiceType: "APPEL_LOYER" } },
    }] : []) as never);
    prismaMock.bankReconciliation.aggregate.mockResolvedValue({ _sum: { amount: reconciledTenant ? 600 : 0 } } as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([] as never);
    prismaMock.tenant.findFirst.mockResolvedValue({ id: TENANT_B } as never);
  }

  it.each([[TENANT_A, 40001], [TENANT_B, 40000]] as const)("refuse la clôture obsolète %s %s", async (tenant, cents) => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    mockClosableTransaction(TENANT_A);
    const result = await closeTransactionWithSurplusCredit(SOCIETY_ID, TX_ID, tenant, cents);
    expect(result.error).toMatch(/a changé/);
    expect(prismaMock.bankTransaction.update).not.toHaveBeenCalled();
    expect(prismaMock.tenantBalanceAdjustment.create).not.toHaveBeenCalled();
  });

  it("le crédit annoncé pour un autre locataire est inscrit dans son compte (reprise créditrice rattachée)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    mockClosableTransaction(TENANT_A);

    const r = await closeTransactionWithSurplusCredit(SOCIETY_ID, TX_ID, TENANT_B);

    expect(r).toEqual({ success: true, data: { creditedAmount: 400, tenantId: TENANT_B } });
    expect(prismaMock.tenantBalanceAdjustment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT_B, amount: -400, isReconciled: true, reconciledBankTransactionId: TX_ID, source: "BANK_RECONCILIATION",
      }),
    });
    // A07 : la clôture crée aussi l'écriture bancaire.
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: true, journalEntryId: "cjournal01" },
    });
  });

  it("le seul bénéficiaire garde le surplus implicite (pas de doublon de crédit)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    mockClosableTransaction(TENANT_B);

    const r = await closeTransactionWithSurplusCredit(SOCIETY_ID, TX_ID, TENANT_B);

    expect(r.success).toBe(true);
    expect(prismaMock.tenantBalanceAdjustment.create).not.toHaveBeenCalled();
  });
});

// ─── A04 ─────────────────────────────────────────────────────────────────────

describe("A04 — paiement manuel quand l'écriture comptable échoue", () => {
  it("exercice clôturé : erreur claire, paiement et statut écrits dans la même transaction annulée", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const { isInTransaction } = serializeTransactions();
    const writesOutside: string[] = [];
    prismaMock.invoice.findFirst.mockResolvedValue({
      id: INVOICE_1, societyId: SOCIETY_ID, tenantId: TENANT_A, invoiceNumber: "FAC-1", status: "ENVOYEE",
      invoiceType: "APPEL_LOYER", totalTTC: 600, payments: [], creditNotes: [],
    } as never);
    prismaMock.payment.create.mockImplementation((async (args: { data: object }) => {
      if (!isInTransaction()) writesOutside.push("payment");
      return { id: "cpay1", ...args.data };
    }) as never);
    prismaMock.payment.findFirst.mockResolvedValue({
      id: "cpay1", amount: 600, paidAt: new Date("2025-06-15"), method: "chèque", reference: null,
      invoice: { invoiceNumber: "FAC-1", tenant: { firstName: "Jean", lastName: "Dupont", companyName: null, entityType: "PERSONNE_PHYSIQUE" } },
    } as never);
    prismaMock.accountingAccount.findFirst.mockResolvedValue({ id: "acc", code: "411000", label: "Locataires" } as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "fy-2025", isClosed: true } as never);

    const r = await recordPayment(SOCIETY_ID, { invoiceId: "clh3x2z4k0003qh8g7z1y2v3t", amount: 600, paidAt: "2025-06-15" });

    expect(r).toEqual({
      success: false,
      error: "L'exercice comptable du 15/06/2025 est clôturé : le paiement n'a pas été enregistré.",
    });
    expect(writesOutside).toEqual([]);
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
    expect(lockOrder("Invoice")).toBeGreaterThan(-1);
  });
});

// ─── A09 / A10 ───────────────────────────────────────────────────────────────

function mockReconciliation(options: { notes: string | null; otherReconciliations?: number; txAmount?: number }) {
  prismaMock.bankReconciliation.findFirst.mockResolvedValue({
    id: "crec00001", createdAt: new Date("2026-11-20T10:01:00Z"), transactionId: TX_ID, paymentId: "cpay00001",
    payment: {
      id: "cpay00001", createdAt: new Date("2026-11-20T10:00:00Z"), notes: options.notes,
      invoice: {
        id: INVOICE_1, tenantId: TENANT_A, status: "PAYE", totalTTC: 600, dueDate: new Date("2026-11-01"),
        sentAt: new Date("2026-10-25"), isThirdPartyManaged: false, expectedNetAmount: null, creditNotes: [],
      },
      reconciliations: [{ id: "crec00001" }],
    },
    transaction: {
      bankAccountId: "cbank00001", journalEntryId: "cjournal01",
      journalEntry: { id: "cjournal01", status: "BROUILLON", isValidated: false, fiscalYear: { isClosed: false } },
      reconciliations: [{ id: "crec00001" }, ...Array.from({ length: options.otherReconciliations ?? 0 }, (_, i) => ({ id: `crecother${i}` }))],
    },
  } as never);
  prismaMock.bankTransaction.findFirst.mockResolvedValue({
    id: TX_ID, amount: options.txAmount ?? 600, isReconciled: true, journalEntryId: "cjournal01",
  } as never);
  prismaMock.journalEntry.findFirst.mockResolvedValue(null);
  prismaMock.payment.findMany.mockResolvedValue([] as never);
  prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([] as never);
  mockDraftEntryLocks();
}

describe("A09 — annuler un rapprochement ne supprime jamais un vrai paiement", () => {
  it("paiement carte de 600 € rapproché une minute après sa création : détaché, pas supprimé", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    mockReconciliation({ notes: "Paiement en ligne Stripe — session cs_1" });
    prismaMock.bankReconciliation.aggregate.mockResolvedValue({ _sum: { amount: 0 } } as never);

    const r = await unreconcile(SOCIETY_ID, "crec00001");

    expect(r.success).toBe(true);
    expect(prismaMock.payment.delete).not.toHaveBeenCalled();
    expect(prismaMock.payment.update).toHaveBeenCalledWith({ where: { id: "cpay00001" }, data: { isReconciled: false } });
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("paiement créé par le rapprochement (marqueur explicite) : supprimé", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    mockReconciliation({ notes: RECONCILIATION_PAYMENT_NOTE });
    prismaMock.bankReconciliation.aggregate.mockResolvedValue({ _sum: { amount: 0 } } as never);

    const r = await unreconcile(SOCIETY_ID, "crec00001");

    expect(r.success).toBe(true);
    expect(prismaMock.payment.delete).toHaveBeenCalledWith({ where: { id: "cpay00001" } });
  });
});

describe("A10 — retirer une affectation d'un virement ventilé le remet dans la file", () => {
  it("virement de 1 000 € ventilé 600 € + 400 € : après retrait de 600 €, la transaction n'est plus rapprochée", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    mockReconciliation({ notes: RECONCILIATION_PAYMENT_NOTE, otherReconciliations: 1, txAmount: 1000 });
    // Reste affecté après suppression : 400 € sur 1 000 €.
    prismaMock.bankReconciliation.aggregate.mockResolvedValue({ _sum: { amount: 400 } } as never);

    const r = await unreconcile(SOCIETY_ID, "crec00001");

    expect(r.success).toBe(true);
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: false, journalEntryId: null },
    });
    expect(prismaMock.journalEntry.deleteMany).toHaveBeenCalledWith({
      where: { id: "cjournal01", societyId: SOCIETY_ID, status: "BROUILLON" },
    });
  });

  it("le virement reste rapproché si ce qui reste affecté couvre encore tout le montant", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    mockReconciliation({ notes: null, otherReconciliations: 1, txAmount: 1000 });
    prismaMock.bankReconciliation.aggregate.mockResolvedValue({ _sum: { amount: 1000 } } as never);

    const r = await unreconcile(SOCIETY_ID, "crec00001");

    expect(r.success).toBe(true);
    expect(prismaMock.bankTransaction.update).not.toHaveBeenCalled();
  });
});

// ─── A20 ─────────────────────────────────────────────────────────────────────

describe("A20 — échéance d'emprunt rapprochée : écriture toujours équilibrée", () => {
  const loanLine = {
    id: "cloanline1", isPaid: false, dueDate: new Date("2026-03-05"), totalPayment: 1000,
    principalPayment: 850, interestPayment: 120, insurancePayment: 30,
    principalPaidAt: null, interestPaidAt: null, insurancePaidAt: null,
  };

  it("un débit de 985 € n'est pas rapproché d'une échéance de 1 000 € (850 + 120 + 30)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      id: TX_ID, bankAccountId: "cbank00001", amount: -985, transactionDate: new Date("2026-03-05"),
      label: "ECHEANCE PRET", reference: null, journalEntryId: null, isReconciled: false,
    } as never);
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue(loanLine as never);

    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, "cloanline1");

    expect(r.success).toBe(false);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.loanAmortizationLine.update).not.toHaveBeenCalled();
  });

  it("le débit exact de 1 000 € crée une écriture équilibrée 850 + 120 + 30 / 1 000", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    serializeTransactions();
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      id: TX_ID, bankAccountId: "cbank00001", amount: -1000, transactionDate: new Date("2026-03-05"),
      label: "ECHEANCE PRET", reference: null, journalEntryId: null, isReconciled: false,
    } as never);
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue(loanLine as never);

    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, "cloanline1");

    expect(r.success).toBe(true);
    const lines = prismaMock.journalEntry.create.mock.calls[0][0].data.lines as { create: Array<{ debit: number; credit: number }> };
    const debit = lines.create.reduce((s, l) => s + l.debit, 0);
    const credit = lines.create.reduce((s, l) => s + l.credit, 0);
    expect(debit).toBe(1000);
    expect(credit).toBe(1000);
  });

  it("contrôle d'équilibre : une écriture déséquilibrée est refusée avec un message en français", () => {
    expect(amountMatches(985, 1000)).toBe(false);
    expect(amountMatches(1000.004, 1000)).toBe(true);
    expect(() => balancedLines([
      { debit: 1000, credit: 0 },
      { debit: 0, credit: 985 },
    ])).toThrow("n'est pas équilibrée");
  });
});
