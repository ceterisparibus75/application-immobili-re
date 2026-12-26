/**
 * Une seule écriture 512 par mouvement de trésorerie (anomalie B2, audit du
 * 14/12/2026), quel que soit l'ordre des opérations :
 *  - paiement saisi (recordPayment) PUIS rapprochement bancaire (manuel ou auto) ;
 *  - rapprochement qui crée lui-même le paiement (reconcileWithInvoice).
 *
 * Le journal est simulé en mémoire sur le mock Prisma : chaque écriture créée
 * est conservée avec ses lignes et ses comptes, ce qui permet de compter les
 * écritures qui mouvementent un compte 512.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/quittance", () => ({
  generateAndSendQuittance: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/lib/after-response", () => ({ runAfterResponse: vi.fn() }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { recordPayment } from "./invoice-lifecycle";
import {
  autoReconcile,
  generateJournalEntry,
  manualReconcile,
  reconcileWithInvoice,
  unreconcile,
} from "./bank-reconciliation-mutations";

const SOCIETY_ID = "society-1";
const INVOICE_ID = "cinvoice0001";
const TENANT_ID = "ctenant00001";
const PAYMENT_ID = "cpayment0001";
const TX_ID = "ctransact001";
const BANK_ACCOUNT_ID = "cbankacc001";
const RECONCILIATION_ID = "creconcil001";

type StoredLine = { accountId: string; debit: number; credit: number; label?: string };
type StoredEntry = {
  id: string;
  reference: string | null;
  journalType: string;
  status: string;
  isValidated: boolean;
  lines: StoredLine[];
};

let entries: StoredEntry[];
let accounts: Map<string, { id: string; code: string; label: string }>;
let transactionJournalEntryId: string | null;
let entrySeq: number;

const invoice = {
  id: INVOICE_ID,
  societyId: SOCIETY_ID,
  tenantId: TENANT_ID,
  invoiceNumber: "FAC-2026-0001",
  invoiceType: "APPEL_LOYER",
  status: "VALIDEE",
  totalTTC: 500,
  isThirdPartyManaged: false,
  expectedNetAmount: null,
  managementFeeTTC: null,
  payments: [],
};

const bankAccount = { id: BANK_ACCOUNT_ID, bankName: "Banque Test", accountName: "Courant" };

function transaction() {
  return {
    id: TX_ID,
    bankAccountId: BANK_ACCOUNT_ID,
    amount: 500,
    transactionDate: new Date("2026-03-02"),
    label: "VIR DUPONT LOYER MARS",
    reference: "VIR-0302",
    category: null,
    isReconciled: false,
    journalEntryId: transactionJournalEntryId,
    bankAccount,
    reconciliations: [],
  };
}

const payment = {
  id: PAYMENT_ID,
  invoiceId: INVOICE_ID,
  amount: 500,
  paidAt: new Date("2026-03-01"),
  method: "virement",
  reference: "VIR-0302",
  isReconciled: false,
  createdAt: new Date("2026-03-01"),
  invoice: {
    ...invoice,
    tenant: { entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "Dupont", companyName: null },
  },
};

function accountCode(accountId: string): string {
  return [...accounts.values()].find((a) => a.id === accountId)?.code ?? "?";
}

/** Écritures qui mouvementent un compte de banque (512…). */
function bankEntries(): StoredEntry[] {
  return entries.filter((e) => e.lines.some((l) => accountCode(l.accountId).startsWith("512")));
}

function installJournalInMemory() {
  entries = [];
  accounts = new Map();
  entrySeq = 0;

  const upsertAccount = (code: string, label: string) => {
    const existing = accounts.get(code);
    if (existing) return existing;
    const created = { id: `acc-${code}`, code, label };
    accounts.set(code, created);
    return created;
  };

  prismaMock.accountingAccount.findFirst.mockImplementation((async (args: {
    where: { code?: { startsWith?: string } };
  }) => {
    const prefix = args.where.code?.startsWith;
    if (!prefix) return null;
    return [...accounts.values()].sort((a, b) => a.code.localeCompare(b.code)).find((a) => a.code.startsWith(prefix)) ?? null;
  }) as never);
  prismaMock.accountingAccount.upsert.mockImplementation((async (args: {
    create: { code: string; label: string };
  }) => upsertAccount(args.create.code, args.create.label)) as never);

  prismaMock.journalEntry.findFirst.mockImplementation((async (args: {
    where: { reference?: string; id?: string };
  }) => {
    const found = entries.find((e) =>
      args.where.reference !== undefined ? e.reference === args.where.reference : e.id === args.where.id
    );
    return found ? { ...found, fiscalYear: { isClosed: false } } : null;
  }) as never);
  prismaMock.journalEntry.create.mockImplementation((async (args: {
    data: { reference?: string; journalType: string; status?: string; lines: { create: StoredLine[] } };
  }) => {
    entrySeq += 1;
    const entry: StoredEntry = {
      id: `je-${entrySeq}`,
      reference: args.data.reference ?? null,
      journalType: args.data.journalType,
      status: args.data.status ?? "BROUILLON",
      isValidated: false,
      lines: args.data.lines.create.map((l) => ({ ...l })),
    };
    entries.push(entry);
    return { id: entry.id };
  }) as never);
  prismaMock.journalEntry.delete.mockImplementation((async (args: { where: { id: string } }) => {
    entries = entries.filter((e) => e.id !== args.where.id);
    return {};
  }) as never);
  // Relecture sous verrou des brouillons (lockDraftJournalEntries) et
  // suppression conditionnelle au brouillon (relecture R4).
  prismaMock.journalEntry.findMany.mockImplementation((async (args: { where: { id?: { in?: string[] } } }) =>
    entries
      .filter((e) => args.where.id?.in?.includes(e.id))
      .map((e) => ({ ...e, piece: null, fiscalYearId: "fy-default", fiscalYear: { isClosed: false } }))) as never);
  prismaMock.journalEntry.deleteMany.mockImplementation((async (args: { where: { id: string; status?: string } }) => {
    const before = entries.length;
    entries = entries.filter((e) => !(e.id === args.where.id && (!args.where.status || e.status === args.where.status)));
    return { count: before - entries.length };
  }) as never);
  prismaMock.journalEntryLine.updateMany.mockImplementation((async (args: {
    where: { journalEntryId: string; account: { code: { startsWith: string } } };
    data: { accountId: string };
  }) => {
    const entry = entries.find((e) => e.id === args.where.journalEntryId);
    let count = 0;
    for (const line of entry?.lines ?? []) {
      if (accountCode(line.accountId).startsWith(args.where.account.code.startsWith)) {
        line.accountId = args.data.accountId;
        count += 1;
      }
    }
    return { count };
  }) as never);

  prismaMock.bankTransaction.update.mockImplementation((async (args: {
    data: { journalEntryId?: string | null };
  }) => {
    if ("journalEntryId" in args.data) transactionJournalEntryId = args.data.journalEntryId ?? null;
    return transaction();
  }) as never);
  // Écriture du paiement rattachée à une autre transaction ? Non.
  prismaMock.bankTransaction.findFirst.mockImplementation((async (args: {
    where: { journalEntryId?: string };
  }) => (args.where.journalEntryId ? null : transaction())) as never);
}

beforeEach(() => {
  transactionJournalEntryId = null;
  installJournalInMemory();
  mockAuthSession("COMPTABLE", SOCIETY_ID);

  prismaMock.invoice.findFirst.mockResolvedValue(invoice as never);
  prismaMock.invoice.findUnique.mockResolvedValue({ tenantId: TENANT_ID } as never);
  prismaMock.invoice.update.mockResolvedValue({} as never);
  prismaMock.payment.create.mockResolvedValue({ ...payment } as never);
  prismaMock.payment.findFirst.mockResolvedValue(payment as never);
  prismaMock.payment.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.payment.update.mockResolvedValue({} as never);
  prismaMock.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } } as never);
  prismaMock.bankReconciliation.create.mockResolvedValue({ id: RECONCILIATION_ID } as never);
});

describe("une seule écriture 512 par encaissement", () => {
  it("paiement saisi puis rapprochement manuel : l'écriture du paiement est rattachée, aucune seconde écriture", async () => {
    const paid = await recordPayment(SOCIETY_ID, {
      invoiceId: INVOICE_ID,
      amount: 500,
      paidAt: "2026-03-01",
      method: "virement",
      reference: "VIR-0302",
    });
    expect(paid.success).toBe(true);
    expect(bankEntries()).toHaveLength(1);
    const paymentEntryId = bankEntries()[0].id;

    const reconciled = await manualReconcile(SOCIETY_ID, { transactionId: TX_ID, paymentId: PAYMENT_ID });

    expect(reconciled).toEqual({ success: true });
    expect(bankEntries()).toHaveLength(1);
    expect(entries).toHaveLength(1);
    expect(transactionJournalEntryId).toBe(paymentEntryId);
    // La ligne de banque est portée sur le 512 de la banque de la transaction.
    const bankLine = bankEntries()[0].lines.find((l) => accountCode(l.accountId).startsWith("512"));
    expect(accountCode(bankLine!.accountId)).not.toBe("512000");
    expect(bankLine!.debit).toBe(500);
  });

  it("paiement saisi puis rapprochement automatique : une seule écriture 512", async () => {
    await recordPayment(SOCIETY_ID, {
      invoiceId: INVOICE_ID,
      amount: 500,
      paidAt: "2026-03-01",
      reference: "VIR-0302",
    });
    prismaMock.bankAccount.findFirst.mockResolvedValue({ id: BANK_ACCOUNT_ID, societyId: SOCIETY_ID } as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([transaction()] as never);
    prismaMock.payment.findMany.mockResolvedValue([payment] as never);

    const result = await autoReconcile(SOCIETY_ID, BANK_ACCOUNT_ID);

    expect(result).toEqual({ success: true, data: { matched: 1 } });
    expect(bankEntries()).toHaveLength(1);
    expect(transactionJournalEntryId).toBe(bankEntries()[0].id);
    expect(bankEntries()[0].reference).toBe(`payment:${PAYMENT_ID}`);
  });

  it("écriture de banque générée (brouillon) avant le rapprochement : elle est remplacée par celle du paiement", async () => {
    await recordPayment(SOCIETY_ID, { invoiceId: INVOICE_ID, amount: 500, paidAt: "2026-03-01" });
    // Écriture BQUE générée sur la transaction encore non rapprochée.
    prismaMock.bankTransaction.findFirst.mockResolvedValueOnce({ ...transaction(), reconciliations: [] } as never);
    const generated = await generateJournalEntry(SOCIETY_ID, TX_ID);
    expect(generated.success).toBe(true);
    expect(bankEntries()).toHaveLength(2);

    const reconciled = await manualReconcile(SOCIETY_ID, { transactionId: TX_ID, paymentId: PAYMENT_ID });

    expect(reconciled).toEqual({ success: true });
    expect(bankEntries()).toHaveLength(1);
    expect(bankEntries()[0].reference).toBe(`payment:${PAYMENT_ID}`);
    expect(transactionJournalEntryId).toBe(bankEntries()[0].id);
  });

  it("refuse le rapprochement si l'écriture de la transaction est validée (pas de doublon silencieux)", async () => {
    await recordPayment(SOCIETY_ID, { invoiceId: INVOICE_ID, amount: 500, paidAt: "2026-03-01" });
    entries.push({
      id: "je-validee",
      reference: null,
      journalType: "BQUE",
      status: "VALIDEE",
      isValidated: true,
      lines: [{ accountId: accounts.get("512000")!.id, debit: 500, credit: 0 }],
    });
    transactionJournalEntryId = "je-validee";

    const reconciled = await manualReconcile(SOCIETY_ID, { transactionId: TX_ID, paymentId: PAYMENT_ID });

    expect(reconciled.success).toBe(false);
    expect(reconciled.error).toMatch(/contre-passez/);
    expect(entries.map((e) => e.id)).toContain("je-validee");
  });

  it("rapprochement qui crée le paiement : une seule écriture 512, aucune écriture propre au paiement", async () => {
    const result = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);

    expect(result).toEqual({ success: true });
    expect(bankEntries()).toHaveLength(1);
    expect(entries.some((e) => e.reference?.startsWith("payment:"))).toBe(false);
    expect(transactionJournalEntryId).toBe(bankEntries()[0].id);
  });

  it("annuler le rapprochement conserve l'écriture d'encaissement du paiement saisi", async () => {
    await recordPayment(SOCIETY_ID, { invoiceId: INVOICE_ID, amount: 500, paidAt: "2026-03-01" });
    await manualReconcile(SOCIETY_ID, { transactionId: TX_ID, paymentId: PAYMENT_ID });
    const ownEntry = bankEntries()[0];

    prismaMock.bankReconciliation.findFirst.mockResolvedValue({
      id: RECONCILIATION_ID,
      transactionId: TX_ID,
      paymentId: PAYMENT_ID,
      createdAt: new Date("2026-03-05"),
      transaction: {
        ...transaction(),
        journalEntry: { ...ownEntry, fiscalYear: { isClosed: false } },
        reconciliations: [{ id: RECONCILIATION_ID }],
      },
      payment: {
        id: PAYMENT_ID,
        createdAt: new Date("2026-03-01"),
        invoice: { ...invoice, dueDate: new Date("2026-03-05"), sentAt: null },
        reconciliations: [{ id: RECONCILIATION_ID }],
      },
    } as never);
    prismaMock.bankReconciliation.delete.mockResolvedValue({} as never);
    prismaMock.tenantBalanceAdjustment.deleteMany.mockResolvedValue({ count: 0 } as never);

    const result = await unreconcile(SOCIETY_ID, RECONCILIATION_ID);

    expect(result).toEqual({ success: true });
    expect(entries.map((e) => e.id)).toEqual([ownEntry.id]);
    expect(transactionJournalEntryId).toBeNull();
    expect(prismaMock.payment.delete).not.toHaveBeenCalled();
  });
});
