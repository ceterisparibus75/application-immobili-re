import { describe, it, expect, vi, beforeEach } from "vitest";

import { UserRole } from "@/generated/prisma/client";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { reconcileTransactionWithAllocations } from "./bank-reconciliation-mutations";

const SOCIETY_ID = "society-1";
const TX_ID = "ctxalloc01";
const INVOICE_A = "cinvoicea1";
const INVOICE_B = "cinvoiceb2";
const TENANT_ID = "ctenant001";

let existingOnTx = 0;

function mockTransaction(amount: number, existingAllocations: number[] = []) {
  existingOnTx = existingAllocations.reduce((sum, a) => sum + a, 0);
  prismaMock.bankTransaction.findFirst.mockResolvedValue({
    id: TX_ID,
    bankAccountId: "cbankacc01",
    amount,
    transactionDate: new Date("2026-05-06"),
    reference: "VIR-MEUTH-001",
    reconciliations: existingAllocations.map((a, i) => ({ id: `r${i}`, amount: a })),
  } as never);
}

function mockInvoices(
  invoices: Array<{ id: string; tenantId: string; totalTTC: number; status?: string; invoiceType?: string }>
) {
  prismaMock.invoice.findMany.mockResolvedValue(
    invoices.map((i) => ({
      id: i.id,
      tenantId: i.tenantId,
      leaseId: "clease0001",
      totalTTC: i.totalTTC,
      invoiceType: i.invoiceType ?? "APPEL_LOYER",
      isThirdPartyManaged: false,
      expectedNetAmount: null,
      status: i.status ?? "ENVOYEE",
    })) as never,
  );
}

function mockTxScope() {
  const created = {
    paymentIds: [] as string[],
    balanceAdjustmentId: null as string | null,
  };
  const txMock = {
    payment: {
      create: vi.fn().mockImplementation((args) => {
        const id = `cpay${created.paymentIds.length + 1}`;
        created.paymentIds.push(id);
        return Promise.resolve({ id, ...args.data });
      }),
      aggregate: vi.fn().mockResolvedValue({ _sum: { amount: 9999 } }),
    },
    // Verrou de ligne et relectures sous verrou (A03/A05) : délégués au mock Prisma.
    $queryRaw: vi.fn().mockResolvedValue([]),
    bankReconciliation: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "crec1" }),
      aggregate: vi.fn().mockImplementation(async () => ({ _sum: { amount: existingOnTx } })),
    },
    invoice: {
      update: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockImplementation((args) => prismaMock.invoice.findMany(args)),
    },
    accountingAccount: {
      findFirst: vi.fn().mockResolvedValue(null),
      upsert: vi.fn().mockImplementation(async (args) => ({ id: `acc-${args.create.code}` })),
    },
    journalEntry: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: "cjournal01" }) },
    fiscalYear: {
      findFirst: vi.fn().mockResolvedValue({ id: "fy-default", isClosed: false }),
      count: vi.fn().mockResolvedValue(1),
    },
    tenantBalanceAdjustment: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation((args) => {
        const id = "cadj0001";
        created.balanceAdjustmentId = id;
        return Promise.resolve({ id, ...args.data });
      }),
    },
    bankTransaction: {
      update: vi.fn().mockResolvedValue({}),
      findFirst: vi.fn().mockImplementation((args) => prismaMock.bankTransaction.findFirst(args)),
    },
  };
  prismaMock.$transaction.mockImplementation(async (fn) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (fn as any)(txMock as any),
  );
  return { txMock, created };
}

describe("reconcileTransactionWithAllocations", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([[TENANT_ID, 4.66, true], ["autre", 4.66, false], [TENANT_ID, 4.67, false]] as const)(
    "reliquat déjà crédité, destinataire %s montant %s", async (tenantId, amount, success) => {
      mockAuthSession(UserRole.COMPTABLE);
      mockTransaction(8300, [8295.34]);
      prismaMock.bankTransaction.findFirst.mockResolvedValue({
        id: TX_ID, amount: 8300, isReconciled: true, journalEntryId: "entry", transactionDate: new Date(),
        reconciliations: [{ amount: 8295.34 }],
      } as never);
      mockInvoices([{ id: INVOICE_B, tenantId, totalTTC: 8 }]);
      const { txMock, created } = mockTxScope();
      txMock.bankReconciliation.findMany.mockResolvedValue([{ transactionId: TX_ID, amount: 8295.34,
        payment: { invoice: { id: INVOICE_A, tenantId: TENANT_ID, status: "PAYE", invoiceType: "APPEL_LOYER" } } }]);
      const result = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [{ invoiceId: INVOICE_B, amount }]);
      expect(result.success).toBe(success);
      expect(created.paymentIds).toHaveLength(success ? 1 : 0);
      expect(txMock.journalEntry.create).not.toHaveBeenCalled();
      expect(txMock.tenantBalanceAdjustment.create).not.toHaveBeenCalled();
    });

  it("rejette si non authentifié", async () => {
    mockUnauthenticated();
    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 100 },
    ]);
    expect(r.success).toBe(false);
  });

  it("rejette si aucune allocation", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, []);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/Aucune facture/);
  });

  it("rejette une facture dupliquée", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 600 },
      { invoiceId: INVOICE_A, amount: 600 },
    ]);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/plusieurs fois/);
  });

  it("rejette un montant <= 0", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 0 },
    ]);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/strictement positifs/);
  });

  it("rejette si la somme dépasse le virement", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(1000);
    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 600 },
      { invoiceId: INVOICE_B, amount: 500 },
    ]);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/dépasse/);
  });

  it("rejette si factures de locataires différents", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(2000);
    mockInvoices([
      { id: INVOICE_A, tenantId: "tenant-1", totalTTC: 1000 },
      { id: INVOICE_B, tenantId: "tenant-2", totalTTC: 1000 },
    ]);
    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 1000 },
      { invoiceId: INVOICE_B, amount: 1000 },
    ]);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/même locataire/i);
  });

  it("refuse le crédit implicite d’un virement partagé avant toute écriture", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(1000, [500]);
    mockInvoices([{ id: INVOICE_B, tenantId: TENANT_ID, totalTTC: 400 }]);
    const { txMock, created } = mockTxScope();
    txMock.bankReconciliation.findMany.mockResolvedValue([{ transactionId: TX_ID, amount: 500,
      payment: { invoice: { id: INVOICE_A, tenantId: "autre", status: "PAYE", invoiceType: "APPEL_LOYER" } } }]);
    const result = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [{ invoiceId: INVOICE_B, amount: 400 }],
      { creditExcessToTenant: true });
    expect(result.error).toMatch(/partagé/);
    expect(created.paymentIds).toHaveLength(0);
  });

  it("cas Meuth : virement 2400 → 2 factures 1200, somme exacte", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(2400);
    mockInvoices([
      { id: INVOICE_A, tenantId: TENANT_ID, totalTTC: 1200 },
      { id: INVOICE_B, tenantId: TENANT_ID, totalTTC: 1200 },
    ]);
    const { txMock } = mockTxScope();

    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 1200 },
      { invoiceId: INVOICE_B, amount: 1200 },
    ]);

    expect(r.success).toBe(true);
    expect(txMock.payment.create).toHaveBeenCalledTimes(2);
    expect(txMock.bankReconciliation.create).toHaveBeenCalledTimes(2);
    expect(txMock.tenantBalanceAdjustment.create).not.toHaveBeenCalled();
    // Clôture et écriture BQUE dans la même opération (anomalie A07).
    expect(txMock.journalEntry.create).toHaveBeenCalledOnce();
    expect(txMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: true, journalEntryId: "cjournal01" },
    });
  });

  it("trop-perçu (virement 3000 pour 2x1200) → aucune TenantBalanceAdjustment, virement bouclé", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(3000);
    mockInvoices([
      { id: INVOICE_A, tenantId: TENANT_ID, totalTTC: 1200 },
      { id: INVOICE_B, tenantId: TENANT_ID, totalTTC: 1200 },
    ]);
    const { txMock } = mockTxScope();

    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 1200 },
      { invoiceId: INVOICE_B, amount: 1200 },
    ]);

    expect(r.success).toBe(true);
    // Le virement affiche déjà son montant intégral (3000) en crédit sur la
    // fiche locataire : créer en plus une TenantBalanceAdjustment de -600
    // doublerait le crédit (balance −1200 au lieu de −600).
    expect(txMock.tenantBalanceAdjustment.create).not.toHaveBeenCalled();
    // Clôture et écriture BQUE dans la même opération (anomalie A07).
    expect(txMock.journalEntry.create).toHaveBeenCalledOnce();
    expect(txMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: true, journalEntryId: "cjournal01" },
    });
  });

  it.each([874.98, 874.971])("refuse la surimputation ou une fraction de centime (%s)", async amount => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(874.97);
    mockInvoices([{id: INVOICE_A, tenantId:TENANT_ID, totalTTC:900}]);
    const {txMock}=mockTxScope();
    const result=await reconcileTransactionWithAllocations(SOCIETY_ID,TX_ID,[{invoiceId:INVOICE_A,amount}]);
    expect(result.success).toBe(false);
    expect(txMock.payment.create).not.toHaveBeenCalled();
  });

  it("refuse un disponible modifié même si la ventilation tient dans le nouveau montant", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(1000);
    mockInvoices([{ id: INVOICE_A, tenantId: TENANT_ID, totalTTC: 600 }]);
    const { txMock } = mockTxScope();
    txMock.tenantBalanceAdjustment.findMany.mockResolvedValue([{ amount: 100 }]);
    const result = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID,
      [{ invoiceId: INVOICE_A, amount: 600 }], { expectedRemainingCents: 100000 });
    expect(result.error).toContain("disponible a changé");
    expect(txMock.payment.create).not.toHaveBeenCalled();
  });

  it("conserve un centime ouvert si la clôture du surplus est désactivée", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(871.51);
    mockInvoices([{id: INVOICE_A, tenantId:TENANT_ID, totalTTC:871.50}]);
    const {txMock}=mockTxScope();
    const result=await reconcileTransactionWithAllocations(SOCIETY_ID,TX_ID,[{invoiceId:INVOICE_A,amount:871.50}],{creditExcessToTenant:false});
    expect(result.success).toBe(true);
    expect(txMock.bankTransaction.update).not.toHaveBeenCalled();
  });

  it("désactive le trop-perçu si creditExcessToTenant = false", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(3000);
    mockInvoices([
      { id: INVOICE_A, tenantId: TENANT_ID, totalTTC: 1200 },
    ]);
    const { txMock } = mockTxScope();

    const r = await reconcileTransactionWithAllocations(
      SOCIETY_ID,
      TX_ID,
      [{ invoiceId: INVOICE_A, amount: 1200 }],
      { creditExcessToTenant: false },
    );

    expect(r.success).toBe(true);
    expect(txMock.tenantBalanceAdjustment.create).not.toHaveBeenCalled();
    // Pas de close de la transaction (PARTIAL : 1800 restants)
    expect(txMock.bankTransaction.update).not.toHaveBeenCalled();
  });

  it("paiement partiel (sans crédit) laisse la transaction non-fermée", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(2400);
    mockInvoices([
      { id: INVOICE_A, tenantId: TENANT_ID, totalTTC: 1200 },
    ]);
    const { txMock } = mockTxScope();

    const r = await reconcileTransactionWithAllocations(
      SOCIETY_ID,
      TX_ID,
      [{ invoiceId: INVOICE_A, amount: 1200 }],
      { creditExcessToTenant: false },
    );

    expect(r.success).toBe(true);
    expect(txMock.payment.create).toHaveBeenCalledTimes(1);
    expect(txMock.bankTransaction.update).not.toHaveBeenCalled();
  });

  it("rejette une transaction débitrice (virement sortant)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(-500);
    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 500 },
    ]);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/cr[ée]ditrice/i);
  });

  it("compte les ventilations déjà existantes (ajout sur transaction partiellement rapprochée)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(2400, [1200]); // 1200 déjà ventilé
    mockInvoices([
      { id: INVOICE_A, tenantId: TENANT_ID, totalTTC: 1200 },
    ]);
    mockTxScope();

    // Tente d'ajouter 1500 alors que 1200 déjà alloué → dépasse 2400
    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 1500 },
    ]);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/dépasse/);
  });

  it("rejette une facture qui n'appartient pas à la société", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(1200);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);

    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 1200 },
    ]);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/introuvables/);
  });
});

describe("reconcileTransactionWithAllocations — factures non encaissables", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthSession(UserRole.COMPTABLE);
    mockTransaction(1000);
  });

  it.each([
    [{ status: "BROUILLON" }, /brouillon ou annulée/],
    [{ status: "ANNULEE" }, /brouillon ou annulée/],
    [{ invoiceType: "AVOIR" }, /avoir ou une quittance/],
    [{ invoiceType: "QUITTANCE" }, /avoir ou une quittance/],
  ])("refuse %j", async (override, message) => {
    const { txMock } = mockTxScope();
    mockInvoices([
      { id: INVOICE_A, tenantId: TENANT_ID, totalTTC: 500 },
      { id: INVOICE_B, tenantId: TENANT_ID, totalTTC: 500, ...override },
    ]);
    const r = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
      { invoiceId: INVOICE_A, amount: 500 },
      { invoiceId: INVOICE_B, amount: 500 },
    ]);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(message);
    expect(txMock.payment.create).not.toHaveBeenCalled();
  });
});

it("refuse de ventiler plus que le solde net des paiements et des avoirs", async () => {
  mockAuthSession(UserRole.COMPTABLE);
  mockTransaction(700);
  prismaMock.invoice.findMany.mockResolvedValue([{
    id: INVOICE_A, tenantId: TENANT_ID, invoiceType: "APPEL_LOYER",
    totalTTC: 1000, status: "PARTIELLEMENT_PAYE",
    payments: [{ amount: 300 }], creditNotes: [{ totalTTC: -200, status: "PAYE", invoiceType: "AVOIR" }],
  }] as never);
  const { txMock } = mockTxScope();
  const result = await reconcileTransactionWithAllocations(SOCIETY_ID, TX_ID, [
    { invoiceId: INVOICE_A, amount: 700 },
  ]);
  expect(result.success).toBe(false);
  expect(result.error).toContain("500.00");
  expect(txMock.payment.create).not.toHaveBeenCalled();
});
