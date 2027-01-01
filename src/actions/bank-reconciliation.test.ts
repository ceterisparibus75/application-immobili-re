import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { mockDraftEntryLocks } from "@/test/draft-entry-locks";
import { Prisma, UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
// generateAndSendQuittance est appelé de façon asynchrone dans reconcileWithInvoice
vi.mock("@/lib/quittance", () => ({
  generateAndSendQuittance: vi.fn().mockResolvedValue({ success: true }),
}));

import {
  autoReconcile,
  manualReconcile,
  unreconcile,
  getUnreconciledTransactions,
  getUnreconciledPayments,
  getReconciledItems,
  getPendingInvoices,
  getUpcomingLoanLines,
  reconcileWithInvoice,
  reconcileWithLoanLine,
  getSupplierInvoicesToReconcile,
  reconcileWithSupplierInvoice,
  getBankReconciliationSuggestions,
  reconcileWithJournalEntry,
  generateMissingBankJournalEntries,
  generateJournalEntry,
} from "./bank-reconciliation";
import { RECONCILIATION_PAYMENT_NOTE } from "@/actions/bank-reconciliation-shared";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";

const SOCIETY_ID = "society-1";
// IDs au format CUID : commence par 'c', min 9 chars, pas de tiret
const ACCOUNT_ID = "caccount01";
const TX_ID = "ctransact01";
const PAYMENT_ID = "cpayment01";
const RECONCIL_ID = "creconci01";

const buildAccount = (overrides = {}) => ({
  id: ACCOUNT_ID,
  societyId: SOCIETY_ID,
  accountName: "Compte principal",
  iban: null,
  currentBalance: 5000,
  ...overrides,
});

const buildTransaction = (overrides = {}) => ({
  id: TX_ID,
  bankAccountId: ACCOUNT_ID,
  isReconciled: false,
  amount: 500,
  transactionDate: new Date("2026-03-01"),
  reference: "REF-001",
  label: "Virement entrant",
  ...overrides,
});

const buildPayment = (overrides = {}) => ({
  id: PAYMENT_ID,
  amount: 500,
  paidAt: new Date("2026-03-01"),
  isReconciled: false,
  reference: "REF-001",
  invoiceId: "cinvoice01",
  invoice: { isThirdPartyManaged: false, expectedNetAmount: null },
  ...overrides,
});

// ─── autoReconcile ────────────────────────────────────────────────────────────

/**
 * Comptes créés à la demande, identifiés par leur code : les comptes ne sont
 * plus tous demandés dans le même ordre (compte locataire cherché dans le plan
 * avant d'être créé).
 */
function mockAccountsByCode() {
  const ids: Record<string, string> = { "411000": "account-411" };
  prismaMock.accountingAccount.upsert.mockImplementation((async (args: { where: { societyId_code: { code: string } }; create: { code: string; label: string; type: string } }) => {
    const code = args.where.societyId_code.code;
    const id = code.startsWith("512") ? "account-512" : ids[code] ?? `account-${code}`;
    return { id, code, label: args.create.label, type: args.create.type };
  }) as never);
}

describe("autoReconcile", () => {
  beforeEach(() => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction() as never);
    prismaMock.payment.updateMany.mockResolvedValue({ count: 1 });
  });

  it.each(["reprise", "ventilation", "paiement réservé"])("ignore un conflit sous verrou (%s)", async conflict => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([buildTransaction()] as never);
    prismaMock.payment.findMany.mockResolvedValue([buildPayment()] as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue(conflict === "reprise" ? [{ amount: 10 }] as never : []);
    prismaMock.bankReconciliation.aggregate.mockResolvedValue({ _sum: { amount: conflict === "ventilation" ? 15 : 0 } } as never);
    if (conflict === "paiement réservé") prismaMock.payment.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );
    expect(await autoReconcile(SOCIETY_ID, ACCOUNT_ID)).toMatchObject({ success: true, data: { matched: 0 } });
    expect(prismaMock.bankReconciliation.create).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role insuffisant (min COMPTABLE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si compte introuvable", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(null);
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Compte introuvable");
  });

  it("retourne matched = 0 si aucune transaction à rapprocher", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([]);
    prismaMock.payment.findMany.mockResolvedValue([]);

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(0);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "UPDATE", entity: "BankAccount" })
    );
  });

  it("rapproche avec un match exact (référence + montant) — lignes 121-135", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: 500, reference: "REF-001" }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({ amount: 500, reference: "REF-001" }),
    ] as never);
    prismaMock.$transaction.mockResolvedValue([{}, {}, {}] as never);

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(1);
  });

  it("crée l'écriture BQUE lors d'un rapprochement automatique exact", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: 500, reference: "REF-001", journalEntryId: null }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({
        amount: 500,
        reference: "REF-001",
        invoice: { isThirdPartyManaged: false, expectedNetAmount: null, managementFeeTTC: null },
      }),
    ] as never);
    mockAccountsByCode();
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);

    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(1);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          journalType: "BQUE",
          lines: {
            create: [
              { accountId: "account-512", debit: 500, credit: 0, label: "Virement entrant" },
              { accountId: "account-411", debit: 0, credit: 500, label: "Virement entrant" },
            ],
          },
        }),
      })
    );
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: true, journalEntryId: JOURNAL_ID },
    });
  });

  it("crédite le compte locataire de la vente (premier 411 du plan, sinon 411000), jamais un compte « 411 » à part", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: 500, reference: "REF-001", journalEntryId: null }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({
        amount: 500,
        reference: "REF-001",
        invoice: { isThirdPartyManaged: false, expectedNetAmount: null, managementFeeTTC: null },
      }),
    ] as never);
    mockAccountsByCode();
    prismaMock.accountingAccount.findFirst.mockImplementation((async (args: { where: { code: { startsWith: string } } }) =>
      args.where.code.startsWith === "411" ? { id: "account-411100", code: "411100", label: "Locataires" } : null) as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);

    expect(r.success).toBe(true);
    const lines = (prismaMock.journalEntry.create.mock.calls[0]![0] as { data: { lines: { create: Array<{ accountId: string; credit: number }> } } }).data.lines.create;
    expect(lines).toContainEqual(expect.objectContaining({ accountId: "account-411100", credit: 500 }));
    const codes = prismaMock.accountingAccount.upsert.mock.calls.map((c) => (c[0] as { where: { societyId_code: { code: string } } }).where.societyId_code.code);
    expect(codes).not.toContain("411");
    expect(codes).not.toContain("411000");
  });

  it("passe 2 : montant exact et date à ±3 jours, références différentes", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: 500, reference: "TX-REF", transactionDate: new Date("2026-03-01") }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({ amount: 500, reference: "PAY-REF", paidAt: new Date("2026-03-02") }),
    ] as never);
    prismaMock.$transaction.mockResolvedValue([{}, {}, {}] as never);

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(1);
  });

  it("passe 2 : le règlement exact d'un autre locataire passe avant celui à un centime (aucune tolérance hors compte rendu)", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction({ amount: 1000 }) as never);
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: 1000, reference: null, transactionDate: new Date("2026-02-05") }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({ id: "cpay-locataire-a", amount: 1000.01, reference: null, paidAt: new Date("2026-02-04"), invoiceId: "cinv-a" }),
      buildPayment({ id: "cpay-locataire-b", amount: 1000, reference: null, paidAt: new Date("2026-02-05"), invoiceId: "cinv-b" }),
    ] as never);
    mockAccountsByCode();
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.data?.matched).toBe(1);
    const linked = prismaMock.bankReconciliation.create.mock.calls.map((c) => (c[0] as { data: { paymentId: string } }).data.paymentId);
    expect(linked).toEqual(["cpay-locataire-b"]);
  });

  it("un centime d'écart sur une facture de la facturation : aucun rapprochement automatique ni manuel", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: 1055.99, reference: null, transactionDate: new Date("2026-02-05") }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({ amount: 1056, reference: null, paidAt: new Date("2026-02-05"), invoice: { id: "cinv-fact", isThirdPartyManaged: true, expectedNetAmount: 1056, managementFeeTTC: 144 } }),
    ] as never);
    prismaMock.journalEntry.findMany.mockResolvedValue([] as never); // aucune écriture invoice:<id>:agence
    prismaMock.$transaction.mockResolvedValue([{}, {}, {}] as never);

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.data?.matched).toBe(0);
  });

  it("rapproche avec le montant net pour gestion tiers — lignes 158-169", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: 460, reference: null }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({ amount: 500, reference: null, invoice: { isThirdPartyManaged: true, expectedNetAmount: 460 } }),
    ] as never);
    prismaMock.$transaction.mockResolvedValue([{}, {}, {}] as never);

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(1);
  });

  it("ignore les débits bancaires pour les paiements locataires", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: -500, reference: "REF-001" }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({ amount: 500, reference: "REF-001" }),
    ] as never);

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(0);
  });

  it("retourne une erreur générique si la BDD échoue dans autoReconcile (lignes 193-194)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockRejectedValue(new Error("DB error"));
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors du rapprochement automatique" });
  });

  it("ignore une transaction dont l'id est déjà utilisé (ligne 118)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ id: "ctx-dup01", amount: 500, reference: "REF-DUP" }),
      buildTransaction({ id: "ctx-dup01", amount: 500, reference: "REF-DUP" }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({ id: "cpay-dup1", amount: 500, reference: "REF-DUP" }),
    ] as never);
    prismaMock.$transaction.mockResolvedValue([{}, {}, {}] as never);
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(1);
  });

  it("passe 4 : rapproche par montant exact unique même si date > 3j", async () => {
    // Cas AESIO signalé : le paiement a été saisi (lettrage comptable fait)
    // bien avant/après l'import bancaire → paidAt éloigné du virement réel.
    // On doit malgré tout lier automatiquement puisqu'un seul payment
    // non rapproché a ce montant exact.
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: 3739.8, reference: null, transactionDate: new Date("2026-06-29") }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({
        amount: 3739.8,
        reference: null,
        paidAt: new Date("2026-04-15"), // > 3 jours du virement bancaire
        invoice: { isThirdPartyManaged: false, expectedNetAmount: null },
      }),
    ] as never);
    prismaMock.$transaction.mockResolvedValue([{}, {}, {}] as never);

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(1);
  });

  it("passe 4 : n'auto-lie PAS quand plusieurs payments ont le même montant (ambigu)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: 500, reference: null, transactionDate: new Date("2026-06-29") }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({
        id: "cpay-amb1",
        amount: 500,
        reference: null,
        paidAt: new Date("2026-04-15"),
        invoice: { isThirdPartyManaged: false, expectedNetAmount: null },
      }),
      buildPayment({
        id: "cpay-amb2",
        amount: 500,
        reference: null,
        paidAt: new Date("2026-04-16"),
        invoice: { isThirdPartyManaged: false, expectedNetAmount: null },
      }),
    ] as never);
    prismaMock.$transaction.mockResolvedValue([{}, {}, {}] as never);

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(0);
  });

  it("passe 4 : un règlement seul et un groupe d'un compte rendu de même somme → ambigu, rien n'est rapproché d'office", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ amount: 1056, reference: null, transactionDate: new Date("2026-06-29") }),
    ] as never);
    const crg = (net: number) => ({ isThirdPartyManaged: true, expectedNetAmount: net, leaseId: "bail-1" });
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({ id: "cpay-seul", amount: 1056, reference: null, paidAt: new Date("2026-04-15"), invoice: { isThirdPartyManaged: false, expectedNetAmount: null } }),
      buildPayment({ id: "cpay-crg1", amount: 500, reference: "CRG juin 2026 - lot A", paidAt: new Date("2026-04-01"), invoiceId: "cinv-a", invoice: crg(500) }),
      buildPayment({ id: "cpay-crg2", amount: 556, reference: "CRG juin 2026 - lot A", paidAt: new Date("2026-04-01"), invoiceId: "cinv-b", invoice: crg(556) }),
    ] as never);
    prismaMock.$transaction.mockResolvedValue([{}, {}, {}] as never);

    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(0);
    expect(prismaMock.bankReconciliation.create).not.toHaveBeenCalled();
  });

  it("couvre lignes 140, 159, 160 : paiement déjà utilisé et invoice non-tiers", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankAccount.findFirst.mockResolvedValue(buildAccount() as never);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({ id: "ctx-first1", amount: 500, reference: "REF-AAA" }),
      buildTransaction({ id: "ctx-secon1", amount: 500, reference: null }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      buildPayment({ id: "cpay-aaa1", amount: 500, reference: "REF-AAA", invoice: { isThirdPartyManaged: false, expectedNetAmount: null } }),
      buildPayment({ id: "cpay-bbb1", amount: 999, reference: null, paidAt: new Date("2026-03-01"), invoice: { isThirdPartyManaged: false, expectedNetAmount: null } }),
    ] as never);
    prismaMock.$transaction.mockResolvedValue([{}, {}, {}] as never);
    const r = await autoReconcile(SOCIETY_ID, ACCOUNT_ID);
    expect(r.success).toBe(true);
    expect(r.data?.matched).toBe(1);
  });
});

// ─── manualReconcile ──────────────────────────────────────────────────────────

describe("manualReconcile", () => {
  const validInput = { transactionId: TX_ID, paymentId: PAYMENT_ID };

  beforeEach(() => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction() as never);
    prismaMock.payment.findFirst.mockResolvedValue(buildPayment() as never);
    prismaMock.bankReconciliation.create.mockResolvedValue({ id: RECONCIL_ID } as never);
    prismaMock.bankTransaction.update.mockResolvedValue(buildTransaction({ isReconciled: true }) as never);
    prismaMock.payment.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.accountingAccount.upsert.mockResolvedValue({ id: "account-default" } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );
    prismaMock.invoice.findUnique.mockResolvedValue(null);
  });

  it("refuse le paiement si un autre rapprochement vient de le réserver", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.payment.updateMany.mockResolvedValue({ count: 0 });
    const result = await manualReconcile(SOCIETY_ID, validInput);
    expect(result.error).toContain("Règlement déjà rapproché");
    expect(prismaMock.bankReconciliation.create).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role insuffisant (min COMPTABLE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("erreur si transactionId n'est pas un CUID", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const r = await manualReconcile(SOCIETY_ID, { transactionId: "bad-id", paymentId: PAYMENT_ID });
    expect(r.success).toBe(false);
  });

  it("erreur si transaction introuvable", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockResolvedValue(null);
    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Transaction introuvable ou déjà rapprochée");
  });

  it("ne charge que les transactions non rapprochées", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(prismaMock.bankTransaction.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: TX_ID,
          isReconciled: false,
        }),
      })
    );
  });

  it("refuse de rapprocher un paiement locataire avec un débit bancaire", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction({ amount: -500 }) as never);

    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/créditrice/i);
  });

  it("erreur si paiement introuvable", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.payment.findFirst.mockResolvedValue(null);
    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Paiement introuvable");
  });

  it("refuse un rapprochement manuel si le montant ne correspond pas au paiement", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.payment.findFirst.mockResolvedValue(buildPayment({ amount: 450 }) as never);

    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/montant/i);
  });

  it("un centime d'écart sur un règlement hors compte rendu : refusé", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.payment.findFirst.mockResolvedValue(buildPayment({ amount: 500.01, invoice: { id: "cinv-fact", isThirdPartyManaged: false, expectedNetAmount: null } }) as never);
    prismaMock.journalEntry.findMany.mockResolvedValue([] as never);

    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/montant/i);
    expect(prismaMock.bankReconciliation.create).not.toHaveBeenCalled();
  });

  it("crée le rapprochement et l'audit log", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(prismaMock.bankReconciliation.create).toHaveBeenCalled();
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CREATE", entity: "BankReconciliation" })
    );
  });

  it("crée l'écriture BQUE lors d'un rapprochement manuel avec paiement existant", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockResolvedValue(
      buildTransaction({ amount: 500, journalEntryId: null }) as never
    );
    prismaMock.payment.findFirst.mockResolvedValue(
      buildPayment({
        invoice: { isThirdPartyManaged: false, expectedNetAmount: null, managementFeeTTC: null },
      }) as never
    );
    mockAccountsByCode();
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );

    const r = await manualReconcile(SOCIETY_ID, validInput);

    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          journalType: "BQUE",
          lines: {
            create: [
              { accountId: "account-512", debit: 500, credit: 0, label: "Virement entrant" },
              { accountId: "account-411", debit: 0, credit: 500, label: "Virement entrant" },
            ],
          },
        }),
      })
    );
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: true, journalEntryId: JOURNAL_ID },
    });
  });

  it("revalide le chemin locataire si invoice.tenantId trouvé (ligne 258)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.invoice.findUnique.mockResolvedValue({ tenantId: "ctenant001" } as never);
    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
  });

  it("retourne une erreur générique si la BDD échoue dans manualReconcile (lignes 266-267)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockRejectedValue(new Error("DB error"));
    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r).toEqual({ success: false, error: "Erreur lors du rapprochement" });
  });

  it("ne tente pas de récupérer l'invoice si invoiceId est null (B19 arm1)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.payment.findFirst.mockResolvedValue(buildPayment({ invoiceId: null }) as never);
    const r = await manualReconcile(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(prismaMock.invoice.findUnique).not.toHaveBeenCalled();
  });
});

// ─── unreconcile ──────────────────────────────────────────────────────────────

describe("unreconcile", () => {
  const buildReconciliation = () => ({
    id: RECONCIL_ID,
    createdAt: new Date("2026-11-20T10:00:00Z"),
    transactionId: TX_ID,
    paymentId: PAYMENT_ID,
    // Paiement saisi à la main avant le rapprochement : conservé à l'annulation
    payment: {
      id: PAYMENT_ID,
      createdAt: new Date("2026-11-01T10:00:00Z"),
      invoice: {
        id: "inv-unreconcile",
        tenantId: null,
        status: "PAYE",
        totalTTC: 1337.03,
        dueDate: new Date("2026-12-01T00:00:00Z"),
        sentAt: new Date("2026-11-25T00:00:00Z"),
        isThirdPartyManaged: false,
        expectedNetAmount: null,
      },
      reconciliations: [{ id: RECONCIL_ID }],
    },
    transaction: {
      bankAccountId: ACCOUNT_ID,
      journalEntryId: null,
      journalEntry: null,
      reconciliations: [{ id: RECONCIL_ID }],
    },
  });

  beforeEach(() => {
    prismaMock.bankReconciliation.findFirst.mockResolvedValue(buildReconciliation() as never);
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      id: TX_ID, amount: 1337.03, isReconciled: true, journalEntryId: null,
    } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Non authentifié");
  });

  it("erreur si role insuffisant (min COMPTABLE requis)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si rapprochement introuvable", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankReconciliation.findFirst.mockResolvedValue(null);
    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Rapprochement introuvable");
  });

  it("annule le rapprochement et crée un audit log", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalled();
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DELETE", entity: "BankReconciliation" })
    );
  });

  it("conserve un paiement saisi à la main (marqué non rapproché)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.payment.delete).not.toHaveBeenCalled();
    expect(prismaMock.payment.update).toHaveBeenCalledWith({
      where: { id: PAYMENT_ID },
      data: { isReconciled: false },
    });
  });

  it("supprime le paiement créé par le rapprochement et rouvre la facture", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const base = buildReconciliation();
    prismaMock.bankReconciliation.findFirst.mockResolvedValue({
      ...base,
      payment: { ...base.payment, createdAt: new Date("2026-11-20T10:00:01Z"), notes: RECONCILIATION_PAYMENT_NOTE },
    } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.payment.findMany.mockResolvedValue([] as never);

    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);

    expect(r.success).toBe(true);
    expect(prismaMock.payment.delete).toHaveBeenCalledWith({ where: { id: PAYMENT_ID } });
    expect(prismaMock.payment.update).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).toHaveBeenCalledWith({
      where: { id: "inv-unreconcile" },
      data: { status: expect.stringMatching(/^(EN_RETARD|ENVOYEE)$/) },
    });
  });

  it("paiement auto supprimé : facture partiellement payée par un autre règlement", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const base = buildReconciliation();
    prismaMock.bankReconciliation.findFirst.mockResolvedValue({
      ...base,
      payment: { ...base.payment, createdAt: base.createdAt, notes: RECONCILIATION_PAYMENT_NOTE },
    } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.payment.findMany.mockResolvedValue([{ amount: 500 }] as never);

    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);

    expect(r.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith({
      where: { id: "inv-unreconcile" },
      data: { status: "PARTIELLEMENT_PAYE" },
    });
  });

  const thirdPartyAutoPayment = () => {
    const base = buildReconciliation();
    prismaMock.bankReconciliation.findFirst.mockResolvedValue({
      ...base,
      payment: {
        ...base.payment,
        createdAt: base.createdAt,
        notes: RECONCILIATION_PAYMENT_NOTE,
        invoice: { ...base.payment.invoice, totalTTC: 1200, isThirdPartyManaged: true, expectedNetAmount: 1056 },
      },
    } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    // Reste : le net saisi à la main (556) et la part de l'agence créée à ce moment-là.
    prismaMock.payment.findMany.mockResolvedValue([
      { id: "cpay-reste", amount: 556, collectedByAgency: false },
      { id: "cpay-agence", amount: 144, collectedByAgency: true },
    ] as never);
    prismaMock.journalEntry.findMany.mockImplementation((async ({ where }: { where: { reference?: { in: string[] } } }) =>
      where.reference?.in.includes("payment:cpay-agence") ? [{ id: "je-part-agence" }] : []) as never);
  };

  it("facture en gestion de tiers qui n'est plus soldée : part de l'agence et son écriture d'honoraires brouillon supprimées ensemble", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    thirdPartyAutoPayment();
    mockDraftEntryLocks();
    prismaMock.journalEntry.deleteMany.mockResolvedValue({ count: 1 } as never);

    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);

    expect(r.success, r.error).toBe(true);
    expect(prismaMock.journalEntry.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["je-part-agence"] }, societyId: SOCIETY_ID, status: "BROUILLON" },
    });
    expect(prismaMock.payment.deleteMany).toHaveBeenCalledWith({ where: { invoiceId: "inv-unreconcile", collectedByAgency: true } });
    const deleteEntryOrder = prismaMock.journalEntry.deleteMany.mock.invocationCallOrder[0]!;
    expect(deleteEntryOrder).toBeLessThan(prismaMock.payment.deleteMany.mock.invocationCallOrder[0]!);
  });

  it("verrouille la facture juste après la transaction bancaire, avant de relire ses règlements", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    thirdPartyAutoPayment();
    mockDraftEntryLocks();
    prismaMock.journalEntry.deleteMany.mockResolvedValue({ count: 1 } as never);
    const order: string[] = [];
    prismaMock.$queryRaw.mockImplementation((async (query: unknown) => {
      const sql = (Array.isArray(query) ? query : ((query as { strings?: string[] })?.strings ?? [])).join("?");
      if (sql.includes('"BankTransaction"')) order.push("transaction");
      if (sql.includes('"Invoice"')) order.push("facture");
      return [];
    }) as never);
    prismaMock.payment.findMany.mockImplementation((async () => {
      order.push("règlements");
      return [
        { id: "cpay-reste", amount: 556, collectedByAgency: false },
        { id: "cpay-agence", amount: 144, collectedByAgency: true },
      ];
    }) as never);

    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);

    expect(r.success, r.error).toBe(true);
    expect(order.slice(0, 3)).toEqual(["transaction", "facture", "règlements"]);
  });

  it("écriture d'honoraires de l'agence validée : annulation refusée avec un message clair, rien n'est supprimé", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    thirdPartyAutoPayment();
    mockDraftEntryLocks({ "je-part-agence": { status: "VALIDEE", isValidated: true } });

    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/^Annulation impossible : l'écriture des honoraires gardés par l'agence/);
    expect(prismaMock.payment.deleteMany).not.toHaveBeenCalled();
  });

  it("compatibilité « Honoraires à la fin » : honoraires portés par l'écriture de banque d'un autre virement (ancienne règle), annulation refusée", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    thirdPartyAutoPayment();
    mockDraftEntryLocks();
    // Part de l'agence sans écriture d'honoraires ; l'écriture de banque d'un
    // autre virement de la facture porte la 622.
    prismaMock.journalEntry.count.mockResolvedValue(0 as never);
    prismaMock.journalEntry.findFirst.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
      where.journalType === "BQUE" && where.lines
        ? { bankTransaction: { id: "ctx-ancien", transactionDate: new Date("2025-02-05T10:00:00Z") } }
        : null) as never);

    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);

    expect(r.success).toBe(false);
    expect(r.error).toBe(
      "Annulation impossible : les honoraires de cette facture sont portés par l'écriture du virement du 05/02/2025. Annulez d'abord le rapprochement de ce virement, puis recommencez.",
    );
    const legacyWhere = (prismaMock.journalEntry.findFirst.mock.calls.find((c) => (c[0] as { where: Record<string, unknown> }).where.journalType === "BQUE")![0] as { where: { bankTransaction: { id: unknown } } }).where;
    expect(legacyWhere.bankTransaction.id).toEqual({ not: TX_ID });
    expect(prismaMock.payment.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.deleteMany).not.toHaveBeenCalled();
  });

  it("garde le paiement s'il a sa propre écriture client", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    const base = buildReconciliation();
    prismaMock.bankReconciliation.findFirst.mockResolvedValue({
      ...base,
      payment: { ...base.payment, createdAt: base.createdAt, notes: RECONCILIATION_PAYMENT_NOTE },
    } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "je-payment" } as never);

    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);

    expect(r.success).toBe(true);
    expect(prismaMock.payment.delete).not.toHaveBeenCalled();
  });

  it("supprime l'écriture BQUE brouillon liée lors du dérapprochement", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankReconciliation.findFirst.mockResolvedValue({
      ...buildReconciliation(),
      transaction: {
        bankAccountId: ACCOUNT_ID,
        journalEntryId: JOURNAL_ID,
        journalEntry: { id: JOURNAL_ID, status: "BROUILLON", isValidated: false },
        reconciliations: [{ id: RECONCIL_ID }],
      },
    } as never);
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      id: TX_ID, amount: 1337.03, isReconciled: true, journalEntryId: JOURNAL_ID,
    } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );

    mockDraftEntryLocks();

    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);

    expect(r.success).toBe(true);
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: false, journalEntryId: null },
    });
    expect(prismaMock.journalEntry.deleteMany).toHaveBeenCalledWith({
      where: { id: JOURNAL_ID, societyId: SOCIETY_ID, status: "BROUILLON" },
    });
  });

  it("refuse le dérapprochement si l'écriture BQUE liée est validée", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankReconciliation.findFirst.mockResolvedValue({
      ...buildReconciliation(),
      transaction: {
        bankAccountId: ACCOUNT_ID,
        journalEntryId: JOURNAL_ID,
        journalEntry: { id: JOURNAL_ID, status: "VALIDEE", isValidated: true },
        reconciliations: [{ id: RECONCIL_ID }],
      },
    } as never);

    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/écriture comptable est validée/);
    expect(prismaMock.bankReconciliation.delete).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.delete).not.toHaveBeenCalled();
  });

  it("retourne une erreur générique si la BDD échoue dans unreconcile (lignes 318-319)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankReconciliation.findFirst.mockRejectedValue(new Error("DB error"));
    const r = await unreconcile(SOCIETY_ID, RECONCIL_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de l'annulation" });
  });
});

// ─── getUnreconciledTransactions ──────────────────────────────────────────────

describe("getUnreconciledTransactions", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getUnreconciledTransactions(SOCIETY_ID, ACCOUNT_ID);
    expect(r).toEqual([]);
  });

  it("déduit aussi les reprises de solde du montant proposé", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: TX_ID, amount: 10.1, reconciliations: [{ amount: 3.02 }] },
    ] as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([
      { reconciledBankTransactionId: TX_ID, amount: 1.03 },
    ] as never);
    const [row] = await getUnreconciledTransactions(SOCIETY_ID, ACCOUNT_ID);
    expect(row).toMatchObject({ remainingAmount: 6.05, alreadyAllocated: 4.05, isPartiallyAllocated: true });
  });

  it("retourne les transactions non rapprochées", async () => {
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([]);
    mockAuthSession(UserRole.LECTURE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      {
        id: TX_ID,
        isReconciled: false,
        amount: -500,
        journalEntryId: JOURNAL_ID,
        reconciliations: [],
      },
    ] as never);
    const r = await getUnreconciledTransactions(SOCIETY_ID, ACCOUNT_ID);
    expect(r).toHaveLength(1);
    expect(r[0].journalEntryId).toBe(JOURNAL_ID);
    expect(r[0].isPartiallyAllocated).toBe(false);
    expect(prismaMock.bankTransaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ journalEntryId: true }),
      })
    );
  });
});

// ─── getUnreconciledPayments ──────────────────────────────────────────────────

describe("getUnreconciledPayments", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getUnreconciledPayments(SOCIETY_ID);
    expect(r).toEqual([]);
  });

  it("retourne les paiements non rapprochés", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.payment.findMany.mockResolvedValue([
      { id: PAYMENT_ID, isReconciled: false, amount: 500 },
    ] as never);
    const r = await getUnreconciledPayments(SOCIETY_ID);
    expect(r).toHaveLength(1);
  });
});

// ─── getReconciledItems ───────────────────────────────────────────────────────

describe("getReconciledItems", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getReconciledItems(SOCIETY_ID, ACCOUNT_ID);
    expect(r).toEqual([]);
  });

  it("distingue les 600 € affectés du virement de 1 000 € encore partiel", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.bankReconciliation.findMany.mockResolvedValue([{
      id: RECONCIL_ID,
      amount: 600,
      transaction: { id: TX_ID, amount: 1000, isReconciled: false, journalEntryId: null },
    }] as never);
    const [item] = await getReconciledItems(SOCIETY_ID, ACCOUNT_ID);
    expect(item.amount).toBe(600);
    expect(item.transaction).toMatchObject({ amount: 1000, isReconciled: false });
    expect(prismaMock.bankReconciliation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          amount: true,
          transaction: expect.objectContaining({
            select: expect.objectContaining({ amount: true, isReconciled: true }),
          }),
        }),
      })
    );
  });

  it("retourne les rapprochements", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.bankReconciliation.findMany.mockResolvedValue([
      {
        id: RECONCIL_ID,
        isValidated: true,
        transaction: { id: TX_ID, journalEntryId: JOURNAL_ID },
      },
    ] as never);
    const r = await getReconciledItems(SOCIETY_ID, ACCOUNT_ID);
    expect(r).toHaveLength(1);
    expect(r[0].transaction.id).toBe(TX_ID);
    expect(r[0].transaction.journalEntryId).toBe(JOURNAL_ID);
    expect(prismaMock.bankReconciliation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          transaction: expect.objectContaining({
            select: expect.objectContaining({
              id: true,
              journalEntryId: true,
            }),
          }),
        }),
      })
    );
  });
});

// ─── getPendingInvoices ───────────────────────────────────────────────────────

describe("getPendingInvoices", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getPendingInvoices(SOCIETY_ID);
    expect(r).toEqual([]);
  });

  it("retourne les factures en attente", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.invoice.findMany.mockResolvedValue([
      { id: "cinvoice01", status: "VALIDEE", invoiceType: "APPEL_LOYER", totalTTC: 500, payments: [{ amount: 150 }] },
    ] as never);
    const r = await getPendingInvoices(SOCIETY_ID);
    expect(r).toHaveLength(1);
    expect(r[0].totalTTC).toBe(350);
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: expect.arrayContaining(["VALIDEE", "ENVOYEE"]) },
        }),
      })
    );
  });
});

// ─── getUpcomingLoanLines ─────────────────────────────────────────────────────

describe("getUpcomingLoanLines", () => {
  it("retourne [] si non authentifié", async () => {
    mockUnauthenticated();
    const r = await getUpcomingLoanLines(SOCIETY_ID);
    expect(r).toEqual([]);
  });

  it("retourne uniquement les échéances de prêt échues non payées", async () => {
    mockAuthSession(UserRole.LECTURE);
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([
      { id: "cloanline01", isPaid: false, dueDate: new Date() },
    ] as never);
    const r = await getUpcomingLoanLines(SOCIETY_ID);
    expect(r).toHaveLength(1);
    expect(prismaMock.loanAmortizationLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isPaid: false,
          OR: [
            { principalPayment: { gte: 0.01 } },
            { interestPayment: { gte: 0.01 } },
            { insurancePayment: { gte: 0.01 } },
          ],
          dueDate: { lte: expect.any(Date) },
        }),
      })
    );
  });
});

// ─── reconcileWithInvoice ─────────────────────────────────────────────────────

const LOAN_LINE_ID = "cloanline01";
const INVOICE_ID = "cinvoice01";

describe("reconcileWithInvoice", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction() as never);
    prismaMock.invoice.findFirst.mockResolvedValue({
      id: INVOICE_ID, totalTTC: 500, invoiceType: "APPEL_LOYER", status: "ENVOYEE",
      isThirdPartyManaged: false, expectedNetAmount: null, tenantId: "ctenant001",
    } as never);
    prismaMock.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } } as never);
    prismaMock.accountingAccount.upsert.mockResolvedValue({ id: "account-default" } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
    prismaMock.payment.create.mockResolvedValue({ id: "cpaynew001" } as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si transaction introuvable", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(null as never);
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Transaction introuvable");
  });

  it("erreur si facture introuvable", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(null as never);
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Facture introuvable");
  });

  it("refuse de créer un paiement de facture depuis un débit bancaire", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction({ amount: -500 }) as never);

    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/créditrice/i);
  });

  it.each([
    [{ status: "BROUILLON" }, /brouillon ou annulée/],
    [{ status: "ANNULEE" }, /brouillon ou annulée/],
    [{ invoiceType: "AVOIR" }, /avoir ou une quittance/],
    [{ invoiceType: "QUITTANCE" }, /avoir ou une quittance/],
  ])("refuse une facture non encaissable %j", async (override, message) => {
    prismaMock.invoice.findFirst.mockResolvedValue({
      id: INVOICE_ID, totalTTC: 500, invoiceType: "APPEL_LOYER", status: "ENVOYEE",
      isThirdPartyManaged: false, expectedNetAmount: null, tenantId: "ctenant001",
      ...override,
    } as never);
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(message);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("refuse un montant confirmé devenu différent sous verrou",async()=>{
    const result=await reconcileWithInvoice(SOCIETY_ID,TX_ID,INVOICE_ID,501);
    expect(result.success).toBe(false);
    expect(result.error).toContain("montant a changé");
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("ne lit les paiements que des factures de la société", async () => {
    await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(prismaMock.payment.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { invoiceId: INVOICE_ID, invoice: { societyId: SOCIETY_ID } } })
    );
  });

  it("rapproche avec succès", async () => {
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CREATE", entity: "BankReconciliation" })
    );
  });

  it("crée l'écriture BQUE lors du rapprochement avec une facture", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(
      buildTransaction({ amount: 500, journalEntryId: null }) as never
    );
    mockAccountsByCode();
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.payment.create.mockResolvedValue({ id: PAYMENT_ID } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);
    prismaMock.bankReconciliation.create.mockResolvedValue({} as never);
    prismaMock.bankTransaction.update.mockResolvedValue({} as never);

    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);

    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          journalType: "BQUE",
          lines: {
            create: [
              { accountId: "account-512", debit: 500, credit: 0, label: "Virement entrant" },
              { accountId: "account-411", debit: 0, credit: 500, label: "Virement entrant" },
            ],
          },
        }),
      })
    );
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { isReconciled: true, journalEntryId: JOURNAL_ID },
    });
  });

  it("retourne une erreur si rôle insuffisant pour reconcileWithInvoice (ForbiddenError ligne 589)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans reconcileWithInvoice (lignes 590-591)", async () => {
    prismaMock.bankTransaction.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors du rapprochement" });
  });

  it("log l'erreur si la génération de quittance auto échoue silencieusement (ligne 582)", async () => {
    const { generateAndSendQuittance } = await import("@/lib/quittance");
    vi.mocked(generateAndSendQuittance).mockRejectedValueOnce(new Error("quittance KO"));
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.payment.create.mockResolvedValue({ id: "cpayment03" } as never);
    prismaMock.invoice.update.mockResolvedValue({ invoiceType: "APPEL_LOYER", status: "PAYE" } as never);
    prismaMock.bankReconciliation.create.mockResolvedValue({} as never);
    prismaMock.bankTransaction.update.mockResolvedValue({} as never);
    // tx 500 + paidSoFar 0 + target 500 => alloue 500 => statut PAYE => déclenche quittance auto
    prismaMock.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } } as never);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(true);
    await vi.runAllTimersAsync().catch(() => {});
    consoleSpy.mockRestore();
  });

  it("transmet l'utilisateur connecté à la quittance automatique (journal d'audit, plus de « system »)", async () => {
    const { generateAndSendQuittance } = await import("@/lib/quittance");
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.payment.create.mockResolvedValue({ id: "cpayment04" } as never);
    prismaMock.invoice.update.mockResolvedValue({ invoiceType: "APPEL_LOYER", status: "PAYE" } as never);
    prismaMock.bankReconciliation.create.mockResolvedValue({} as never);
    prismaMock.bankTransaction.update.mockResolvedValue({} as never);
    prismaMock.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } } as never);
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(true);
    await vi.waitFor(() =>
      expect(vi.mocked(generateAndSendQuittance)).toHaveBeenCalledWith(SOCIETY_ID, INVOICE_ID, expect.any(Date), "user-1")
    );
  });

  it("exécute le callback $transaction dans reconcileWithInvoice (lignes 536, 546-547, 556)", async () => {
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.payment.create.mockResolvedValue({ id: "cpayment02" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);
    prismaMock.bankReconciliation.create.mockResolvedValue({} as never);
    prismaMock.bankTransaction.update.mockResolvedValue({} as never);

    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.payment.create).toHaveBeenCalled();
    expect(prismaMock.invoice.update).toHaveBeenCalled();
  });

  it("utilise le montant net attendu pour gestion tiers (targetAmount = expectedNetAmount)", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue({
      id: INVOICE_ID, totalTTC: 800, invoiceType: "APPEL_LOYER",
      isThirdPartyManaged: true, expectedNetAmount: 460, tenantId: "ctenant001",
    } as never);
    prismaMock.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } } as never);

    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(true);
  });

  it("traite paidAgg._sum.amount=null comme 0 (B43 arm1 — ligne 556)", async () => {
    prismaMock.payment.aggregate.mockResolvedValue({ _sum: { amount: null } } as never);
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(true);
  });

  it("génère le statut PARTIELLEMENT_PAYE si paiement partiel (B47 arm1 — ligne 571, B49 arm1 — ligne 609)", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(
      buildTransaction({ amount: 100, bankAccountId: ACCOUNT_ID }) as never
    );
    prismaMock.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } } as never);
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(true);
    // newTotal = 0 + 100 = 100 < 500 → PARTIELLEMENT_PAYE, aucune quittance
  });

  it("ne revalide pas le chemin locataire si tenantId est null (B48 arm1 — ligne 604)", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue({
      id: INVOICE_ID, totalTTC: 500, invoiceType: "APPEL_LOYER",
      isThirdPartyManaged: false, expectedNetAmount: null, tenantId: null,
    } as never);
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(true);
  });

  it("génère le payment avec reference=undefined si transaction.reference=null (B ligne 571 arm1)", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(
      buildTransaction({ amount: 500, reference: null, bankAccountId: ACCOUNT_ID }) as never
    );
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.payment.create.mockResolvedValue({ id: "cpayment04" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);
    prismaMock.bankReconciliation.create.mockResolvedValue({} as never);
    prismaMock.bankTransaction.update.mockResolvedValue({} as never);
    const r = await reconcileWithInvoice(SOCIETY_ID, TX_ID, INVOICE_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ reference: undefined }) })
    );
  });
});

// ─── reconcileWithLoanLine ────────────────────────────────────────────────────

describe("reconcileWithLoanLine", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction({ amount: -500 }) as never);
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue({
      id: LOAN_LINE_ID, isPaid: false, dueDate: new Date(), totalPayment: 500,
    } as never);
    prismaMock.$transaction.mockResolvedValue([] as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si transaction introuvable", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(null as never);
    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Transaction introuvable");
  });

  it("erreur si échéance introuvable", async () => {
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue(null as never);
    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("Échéance introuvable");
  });

  it("ne charge que les échéances de prêt non payées", async () => {
    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.loanAmortizationLine.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: LOAN_LINE_ID,
          isPaid: false,
        }),
      })
    );
  });

  it("refuse de rapprocher une échéance de prêt avec un crédit bancaire", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction({ amount: 500 }) as never);

    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/débitrice/i);
  });

  it("refuse une échéance de prêt si le montant bancaire ne correspond pas", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction({ amount: -420 }) as never);

    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/montant/i);
  });

  it("rapproche avec l'échéance de prêt avec succès", async () => {
    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "UPDATE", entity: "LoanAmortizationLine" })
    );
  });

  it("crée une écriture BQUE ventilée pour une échéance de prêt", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(
      buildTransaction({
        amount: -520,
        label: "Echéance prêt avril",
        reference: "PRET-04",
        journalEntryId: null,
      }) as never
    );
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue({
      id: LOAN_LINE_ID,
      dueDate: new Date("2026-04-05"),
      principalPayment: 400,
      interestPayment: 100,
      insurancePayment: 20,
      totalPayment: 520,
    } as never);
    prismaMock.accountingAccount.upsert
      .mockResolvedValueOnce({ id: "account-512", code: "512", label: "Banque", type: "5" } as never)
      .mockResolvedValueOnce({ id: "account-164000", code: "164000", label: "Emprunts", type: "1" } as never)
      .mockResolvedValueOnce({ id: "account-661100", code: "661100", label: "Interets", type: "6" } as never)
      .mockResolvedValueOnce({ id: "account-616000", code: "616000", label: "Assurance", type: "6" } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );

    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);

    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          journalType: "BQUE",
          reference: "PRET-04",
          lines: {
            create: [
              { accountId: "account-164000", debit: 400, credit: 0, label: "Remboursement capital emprunt" },
              { accountId: "account-661100", debit: 100, credit: 0, label: "Intérêts d'emprunt" },
              { accountId: "account-616000", debit: 20, credit: 0, label: "Assurance emprunteur" },
              { accountId: "account-512", debit: 0, credit: 520, label: "Echéance prêt avril" },
            ],
          },
        }),
      })
    );
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID, isReconciled: false, AND: { journalEntryId: null } },
      data: { isReconciled: true, journalEntryId: JOURNAL_ID },
    });
  });

  it.each(["interest", "insurance"] as const)("choisit %s puis la part restante, sans doublon", async first => {
    const second = first === "interest" ? "insurance" : "interest";
    const date = new Date("2027-01-02");
    const line = {
      id: LOAN_LINE_ID, isPaid: false, principalPayment: 100, interestPayment: 0.01,
      insurancePayment: 0.01, totalPayment: 100.02, principalPaidAt: date,
      interestPaidAt: null, insurancePaidAt: null,
    };
    const debit = buildTransaction({ amount: -0.01, transactionDate: date, journalEntryId: null });
    prismaMock.bankTransaction.findFirst.mockResolvedValue(debit as never);
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue(line as never);
    prismaMock.$transaction.mockImplementation(async (fn: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fn) ? fn : fn(prismaMock));
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    for (const id of ["bank", "capital", "interest", "insurance", "bank", "capital", "interest", "insurance"]) {
      prismaMock.accountingAccount.upsert.mockResolvedValueOnce({ id } as never);
    }
    const point = (tx: string, fee?: "interest" | "insurance") =>
      reconcileWithLoanLine(SOCIETY_ID, tx, LOAN_LINE_ID, fee);
    expect((await point("A", "principal" as never)).success).toBe(false);
    expect((await point("A", first)).success).toBe(true);
    const firstUpdate = prismaMock.loanAmortizationLine.update.mock.calls[0][0].data;
    expect(firstUpdate).toMatchObject({ isPaid: false, [first + "BankTransactionId"]: "A" });
    expect(firstUpdate).not.toHaveProperty(second + "PaidAt");
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue({ ...line, ...firstUpdate } as never);
    prismaMock.bankTransaction.findFirst.mockResolvedValueOnce(null);
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({ selectedFee: first, components: [first] }),
    }));
    expect((await point("A", first)).success).toBe(false);
    expect((await point("B", first)).success).toBe(false);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledTimes(1);
    expect((await point("B")).success).toBe(true);
    const secondUpdate = prismaMock.loanAmortizationLine.update.mock.calls[1][0].data;
    expect(secondUpdate).toMatchObject({ isPaid: true, [second + "BankTransactionId"]: "B" });
    expect(secondUpdate).not.toHaveProperty(first + "BankTransactionId");
    prismaMock.bankTransaction.findFirst.mockResolvedValueOnce(null);
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue(null);
    expect((await point("B")).success).toBe(false);
    expect((await point("C")).success).toBe(false);
    expect(prismaMock.loanAmortizationLine.update).toHaveBeenCalledTimes(2);
    expect(prismaMock.journalEntry.create.mock.calls.map(([args]) => args.data.lines?.create)).toEqual(
      [first, second].map(accountId => [
        expect.objectContaining({ accountId, debit: 0.01, credit: 0 }),
        expect.objectContaining({ accountId: "bank", credit: 0.01, debit: 0 }),
      ]));
  });

  it("refuse le débit ambigu avant toute écriture", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction({ amount: -0.01, journalEntryId: null }) as never);
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue({
      id: LOAN_LINE_ID, principalPayment: 100, interestPayment: 0.01, insurancePayment: 0.01,
      totalPayment: 100.02, principalPaidAt: null, interestPaidAt: null, insurancePaidAt: null,
    } as never);
    const result = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(result).toMatchObject({ success: false, error: expect.stringContaining("justificatif") });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it.each([
    [0.01, false, false], [100, false, false], [100.01, false, true], [0.01, true, true],
  ] as const)("débit de %s €, capital déjà pointé %s, échéance soldée %s", async (amount, prior, full) => {
    const date = new Date("2027-01-02");
    prismaMock.bankTransaction.findFirst.mockResolvedValue(buildTransaction({
      amount: -amount, transactionDate: date, journalEntryId: null,
    }) as never);
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue({
      id: LOAN_LINE_ID, principalPayment: 100, interestPayment: 0.01, insurancePayment: 0,
      totalPayment: 100.01, principalPaidAt: prior ? date : null, interestPaidAt: null, insurancePaidAt: null,
    } as never);
    for (const id of ["bank", "capital", "interest", "insurance"]) {
      prismaMock.accountingAccount.upsert.mockResolvedValueOnce({ id } as never);
    }
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fn: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fn) ? fn : fn(prismaMock));
    expect((await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID)).success).toBe(true);
    const update = prismaMock.loanAmortizationLine.update.mock.calls[0][0];
    expect(update.where).toMatchObject({ isPaid: false, principalPaidAt: prior ? date : null, interestPaidAt: null });
    expect(update.data).toMatchObject({ isPaid: full, paidAt: full ? date : null });
    expect(update.data.interestBankTransactionId).toBe(amount === 100 ? undefined : TX_ID);
    expect(update.data.principalBankTransactionId).toBe(amount >= 100 ? TX_ID : undefined);
    const lines = prismaMock.journalEntry.create.mock.calls[0][0].data.lines?.create;
    expect(lines).toEqual([
      ...(amount >= 100 ? [expect.objectContaining({ accountId: "capital", debit: 100 })] : []),
      ...(amount !== 100 ? [expect.objectContaining({ accountId: "interest", debit: 0.01 })] : []),
      expect.objectContaining({ accountId: "bank", credit: amount }),
    ]);
  });

  it("rapproche un prélèvement d'intérêts seul sans solder toute l'échéance", async () => {
    const transactionDate = new Date("2026-03-05");
    prismaMock.bankTransaction.findFirst.mockResolvedValue(
      buildTransaction({
        amount: -2716.09,
        label: "00000972856 05/03/26 INTERETS",
        reference: "321",
        transactionDate,
        journalEntryId: null,
      }) as never
    );
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue({
      id: LOAN_LINE_ID,
      dueDate: new Date("2026-03-05"),
      principalPayment: 6509.68,
      interestPayment: 2716.09,
      insurancePayment: 0,
      totalPayment: 9225.77,
      principalPaidAt: null,
      interestPaidAt: null,
      insurancePaidAt: null,
    } as never);
    prismaMock.accountingAccount.upsert
      .mockResolvedValueOnce({ id: "account-512", code: "512", label: "Banque", type: "5" } as never)
      .mockResolvedValueOnce({ id: "account-164000", code: "164000", label: "Emprunts", type: "1" } as never)
      .mockResolvedValueOnce({ id: "account-661100", code: "661100", label: "Interets", type: "6" } as never)
      .mockResolvedValueOnce({ id: "account-616000", code: "616000", label: "Assurance", type: "6" } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );

    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);

    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          journalType: "BQUE",
          lines: {
            create: [
              { accountId: "account-661100", debit: 2716.09, credit: 0, label: "Intérêts d'emprunt" },
              { accountId: "account-512", debit: 0, credit: 2716.09, label: "00000972856 05/03/26 INTERETS" },
            ],
          },
        }),
      })
    );
    expect(prismaMock.loanAmortizationLine.update).toHaveBeenCalledWith({
      where: { id: LOAN_LINE_ID, isPaid: false, principalPayment: 6509.68, interestPayment: 2716.09, insurancePayment: 0, totalPayment: 9225.77, principalPaidAt: null, interestPaidAt: null, insurancePaidAt: null },
      data: {
        interestPaidAt: transactionDate,
        interestBankTransactionId: TX_ID,
        isPaid: false,
        paidAt: null,
      },
    });
  });

  it("solde l'échéance quand le capital est rapproché après les intérêts", async () => {
    const interestPaidAt = new Date("2026-03-05");
    const principalPaidAt = new Date("2026-03-06");
    prismaMock.bankTransaction.findFirst.mockResolvedValue(
      buildTransaction({
        amount: -6509.68,
        label: "00000972856 05/03/26 CAPITAL",
        reference: "318",
        transactionDate: principalPaidAt,
        journalEntryId: null,
      }) as never
    );
    prismaMock.loanAmortizationLine.findFirst.mockResolvedValue({
      id: LOAN_LINE_ID,
      dueDate: new Date("2026-03-05"),
      principalPayment: 6509.68,
      interestPayment: 2716.09,
      insurancePayment: 0,
      totalPayment: 9225.77,
      principalPaidAt: null,
      interestPaidAt,
      interestBankTransactionId: "ctransact02",
      insurancePaidAt: null,
    } as never);
    prismaMock.accountingAccount.upsert
      .mockResolvedValueOnce({ id: "account-512", code: "512", label: "Banque", type: "5" } as never)
      .mockResolvedValueOnce({ id: "account-164000", code: "164000", label: "Emprunts", type: "1" } as never)
      .mockResolvedValueOnce({ id: "account-661100", code: "661100", label: "Interets", type: "6" } as never)
      .mockResolvedValueOnce({ id: "account-616000", code: "616000", label: "Assurance", type: "6" } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );

    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);

    expect(r.success).toBe(true);
    expect(prismaMock.loanAmortizationLine.update).toHaveBeenCalledWith({
      where: { id: LOAN_LINE_ID, isPaid: false, principalPayment: 6509.68, interestPayment: 2716.09, insurancePayment: 0, totalPayment: 9225.77, principalPaidAt: null, interestPaidAt, insurancePaidAt: null },
      data: {
        principalPaidAt,
        principalBankTransactionId: TX_ID,
        isPaid: true,
        paidAt: principalPaidAt,
      },
    });
  });

  it("retourne une erreur si rôle insuffisant pour reconcileWithLoanLine (ForbiddenError ligne 639)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it.each([
    ["P2025", "BankTransaction", true],
    ["P2025", "LoanAmortizationLine", true],
    ["P2002", "AccountingAccount", true],
    ["P2002", "JournalEntry", false],
    ["P2025", "AccountingAccount", false],
  ] as const)("distingue le conflit de rapprochement %s sur %s", async (code, modelName, conflict) => {
    prismaMock.$transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Détail interne", {
      code, clientVersion: "test", meta: { modelName },
    }));
    const result = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(result).toEqual({ success: false, error: conflict
      ? "Une autre opération a modifié les données de ce rapprochement. Actualisez la page et vérifiez le débit et l’échéance avant de réessayer."
      : "Erreur lors du rapprochement" });
  });

  it("retourne une erreur générique si la BDD échoue dans reconcileWithLoanLine (lignes 640-641)", async () => {
    prismaMock.bankTransaction.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const r = await reconcileWithLoanLine(SOCIETY_ID, TX_ID, LOAN_LINE_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors du rapprochement" });
  });
});

// ─── Factures fournisseurs à rapprocher ─────────────────────────────────────

const SUPPLIER_INVOICE_ID = "csupplier01";

describe("getSupplierInvoicesToReconcile", () => {
  it("retourne les factures fournisseurs payées ou validées à matcher avec les débits bancaires", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.supplierInvoice.findMany.mockResolvedValue([
      {
        id: SUPPLIER_INVOICE_ID,
        supplierName: "EDF",
        amountTTC: 450,
        dueDate: new Date("2026-05-05"),
        status: "VALIDATED",
        paymentStatus: null,
        paymentMethod: null,
        paymentReference: null,
        bankAccountId: ACCOUNT_ID,
        bankJournalEntryId: null,
      },
    ] as never);

    const result = await getSupplierInvoicesToReconcile(SOCIETY_ID);

    expect(result).toHaveLength(1);
    expect(result[0].supplierName).toBe("EDF");
    expect(prismaMock.supplierInvoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          societyId: SOCIETY_ID,
          bankJournalEntryId: null,
          amountTTC: { not: null },
        }),
      })
    );
  });
});

describe("reconcileWithSupplierInvoice", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockResolvedValue(
      {
        ...buildTransaction({ amount: -450, bankAccountId: ACCOUNT_ID, journalEntryId: null }),
        bankAccount: { id: ACCOUNT_ID, bankName: "Qonto", accountName: "Compte principal" },
      } as never
    );
    prismaMock.supplierInvoice.findFirst.mockResolvedValue({
      id: SUPPLIER_INVOICE_ID,
      societyId: SOCIETY_ID,
      supplierName: "EDF",
      amountTTC: 450,
      status: "VALIDATED",
      paymentStatus: null,
      bankJournalEntryId: null,
      chargeId: "ccharge001",
    } as never);
    prismaMock.accountingAccount.upsert
      .mockResolvedValueOnce({ id: "account-401", code: "401123456", label: "Fournisseur - EDF", type: "4" } as never)
      .mockResolvedValueOnce({ id: "account-512", code: "512123456", label: "Banque - Qonto Compte principal", type: "5" } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fnOrQueries: ((tx: typeof prismaMock) => Promise<unknown>) | unknown[]) =>
      Array.isArray(fnOrQueries) ? fnOrQueries : fnOrQueries(prismaMock)
    );
  });

  it("rapproche un débit bancaire avec une facture fournisseur et lie l'écriture BQUE", async () => {
    const result = await reconcileWithSupplierInvoice(SOCIETY_ID, TX_ID, SUPPLIER_INVOICE_ID);

    expect(result.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          journalType: "BQUE",
          lines: {
            create: [
              { accountId: "account-401", debit: 450, credit: 0, label: "EDF" },
              { accountId: "account-512", debit: 0, credit: 450, label: "Virement entrant" },
            ],
          },
        }),
      })
    );
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID, isReconciled: false, AND: { journalEntryId: null } },
      data: { isReconciled: true, journalEntryId: JOURNAL_ID },
    });
    expect(prismaMock.supplierInvoice.update).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: SUPPLIER_INVOICE_ID, societyId: SOCIETY_ID, bankJournalEntryId: null }),
      data: expect.objectContaining({
        status: "PAID",
        paymentStatus: "CONFIRMED",
        bankJournalEntryId: JOURNAL_ID,
        bankAccountId: ACCOUNT_ID,
      }),
    });
    expect(prismaMock.accountingAccount.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId_code: { societyId: SOCIETY_ID, code: expect.stringMatching(/^401\d{6}$/) } },
        update: { isActive: true },
        create: expect.objectContaining({
          label: "Fournisseur - EDF",
          type: "4",
        }),
      })
    );
    expect(prismaMock.accountingAccount.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId_code: { societyId: SOCIETY_ID, code: expect.stringMatching(/^512\d{6}$/) } },
        update: { isActive: true },
        create: expect.objectContaining({
          label: "Banque - Qonto Compte principal",
          type: "5",
        }),
      })
    );
  });

  it("ne consomme pas le débit pendant une réservation Qonto", async () => {
    prismaMock.supplierInvoice.findFirst.mockResolvedValue({
      id: SUPPLIER_INVOICE_ID, status: "VALIDATED", amountTTC: 450, paymentStatus: "PENDING",
    } as never);
    const result = await reconcileWithSupplierInvoice(SOCIETY_ID, TX_ID, SUPPLIER_INVOICE_ID);
    expect(result.error).toMatch(/en cours/);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("refuse une facture fournisseur si le montant ne correspond pas au débit bancaire", async () => {
    prismaMock.supplierInvoice.findFirst.mockResolvedValue({
      id: SUPPLIER_INVOICE_ID,
      amountTTC: 449.99,
      status: "VALIDATED",
      bankJournalEntryId: null,
    } as never);

    const result = await reconcileWithSupplierInvoice(SOCIETY_ID, TX_ID, SUPPLIER_INVOICE_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/montant/i);
  });

  it("refuse une facture fournisseur déjà rapprochée avec une autre transaction", async () => {
    prismaMock.supplierInvoice.findFirst.mockResolvedValue({
      id: SUPPLIER_INVOICE_ID,
      amountTTC: 450,
      status: "PAID",
      bankJournalEntryId: JOURNAL_ID,
    } as never);
    prismaMock.bankTransaction.findFirst
      .mockResolvedValueOnce({
        ...buildTransaction({ amount: -450, bankAccountId: ACCOUNT_ID, journalEntryId: null }),
        bankAccount: { id: ACCOUNT_ID, bankName: "Qonto", accountName: "Compte principal" },
      } as never)
      .mockResolvedValueOnce({ id: "other-tx" } as never);

    const result = await reconcileWithSupplierInvoice(SOCIETY_ID, TX_ID, SUPPLIER_INVOICE_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/déjà rapprochée/i);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});

// ─── Suggestions de rapprochement ───────────────────────────────────────────

describe("getBankReconciliationSuggestions", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      buildTransaction({
        id: "ctxsuggest1", reconciliations: [],
        amount: -450,
        label: "PRLV EDF PRO",
        transactionDate: new Date("2026-05-05"),
      }),
      buildTransaction({
        id: "ctxsuggest2", reconciliations: [],
        amount: 1200,
        label: "VIR MARTIN LOYER",
        transactionDate: new Date("2026-05-03"),
      }),
    ] as never);
    prismaMock.payment.findMany.mockResolvedValue([
      {
        id: "cpaysugg1",
        amount: 1200,
        paidAt: new Date("2026-05-02"),
        reference: null,
        invoice: {
          tenant: { companyName: null, firstName: "Jean", lastName: "Martin" },
        },
      },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        id: "cinvsugg1",
        invoiceNumber: "FAC-2026-001",
        totalTTC: 1200,
        dueDate: new Date("2026-05-01"),
        status: "ENVOYEE",
        tenant: { companyName: null, firstName: "Jean", lastName: "Martin" },
        payments: [],
      },
    ] as never);
    prismaMock.supplierInvoice.findMany.mockResolvedValue([
      {
        id: "csuppsugg1",
        supplierName: "EDF",
        amountTTC: 450,
        dueDate: new Date("2026-05-05"),
        status: "VALIDATED",
        paymentStatus: null,
        paymentReference: null,
      },
    ] as never);
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([
      {
        id: "cloansugg1",
        period: 4,
        dueDate: new Date("2026-05-05"),
        principalPayment: 400,
        interestPayment: 50,
        insurancePayment: 0,
        totalPayment: 450,
        principalPaidAt: null,
        interestPaidAt: null,
        insurancePaidAt: null,
        loan: { id: "cloan01", label: "Prêt BNP", lender: "BNP" },
      },
    ] as never);
    prismaMock.journalEntry.findMany.mockResolvedValue([
      {
        id: "cjournalsugg1",
        label: "Frais EDF",
        entryDate: new Date("2026-05-05"),
        reference: null,
        lines: [
          { debit: 450, credit: 0, account: { code: "606100", label: "Energie" } },
          { debit: 0, credit: 450, account: { code: "512", label: "Banque" } },
        ],
      },
    ] as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([] as never);
  });

  it("ne suggère pas un centime ambigu", async () => {
    const dueDate = new Date("2026-05-05");
    prismaMock.bankTransaction.findMany.mockResolvedValue([buildTransaction({
      amount: -0.01, reconciliations: [], transactionDate: dueDate,
    })] as never);
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([{
      id: LOAN_LINE_ID, dueDate, period: 1, loan: { label: "Test" },
      principalPayment: 0, interestPayment: 0.01, insurancePayment: 0.01, totalPayment: 0.02,
    }] as never);
    const [result] = await getBankReconciliationSuggestions(SOCIETY_ID, ACCOUNT_ID);
    expect(result.candidates).not.toContainEqual(expect.objectContaining({ kind: "loanLine" }));
  });

  it("suggère une échéance composée uniquement d’un centime d’intérêts", async () => {
    const dueDate = new Date("2026-05-05");
    prismaMock.bankTransaction.findMany.mockResolvedValue([buildTransaction({
      amount: -0.01, reconciliations: [], transactionDate: dueDate,
    })] as never);
    prismaMock.loanAmortizationLine.findMany.mockResolvedValue([{
      id: LOAN_LINE_ID, dueDate, period: 1, loan: { label: "Test" },
      principalPayment: 0, interestPayment: 0.01, insurancePayment: 0, totalPayment: 0.01,
    }] as never);
    const [result] = await getBankReconciliationSuggestions(SOCIETY_ID, ACCOUNT_ID);
    expect(prismaMock.loanAmortizationLine.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ OR: expect.arrayContaining([{ interestPayment: { gte: 0.01 } }]) }),
    }));
    expect(result.candidates).toContainEqual(expect.objectContaining({ kind: "loanLine", amount: 0.01 }));
  });

  it("compare les factures au reliquat et écarte les opérations incompatibles", async () => {
    prismaMock.bankTransaction.findMany.mockResolvedValue([buildTransaction({
      amount: 1500, reconciliations: [{ amount: 200 }], transactionDate: new Date("2026-05-03"),
    })] as never);
    prismaMock.tenantBalanceAdjustment.findMany
      .mockResolvedValueOnce([{ id: "exc", amount: 1200.01, tenant: {}, dueDate: new Date("2026-05-03") }] as never)
      .mockResolvedValueOnce([{ reconciledBankTransactionId: TX_ID, amount: 100 }] as never);
    const [result] = await getBankReconciliationSuggestions(SOCIETY_ID, ACCOUNT_ID);
    expect(result.candidates.map(c => c.kind)).toEqual(["invoice"]);
    expect(result.bestCandidate?.reason).toContain("reste à affecter");
  });

  it("classe les meilleurs candidats par transaction bancaire avec un score exploitable en UI", async () => {
    const result = await getBankReconciliationSuggestions(SOCIETY_ID, ACCOUNT_ID);

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual(
      expect.objectContaining({
        transactionId: "ctxsuggest1",
        bestCandidate: expect.objectContaining({
          kind: "supplierInvoice",
          targetId: "csuppsugg1",
          score: expect.any(Number),
        }),
      })
    );
    expect(result[1].candidates.map((candidate) => candidate.kind)).toContain("payment");
    expect(result[1].bestCandidate?.score).toBeGreaterThanOrEqual(80);
    expect(prismaMock.supplierInvoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          bankJournalEntryId: null,
          amountTTC: { not: null },
        }),
      })
    );
  });
});

// ─── Rapprochement avec une écriture BQUE existante ─────────────────────────

describe("reconcileWithJournalEntry", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockResolvedValue(
      buildTransaction({ amount: -140, bankAccountId: ACCOUNT_ID, journalEntryId: null }) as never
    );
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: JOURNAL_ID,
      societyId: SOCIETY_ID,
      journalType: "BQUE",
      status: "BROUILLON",
      isValidated: false,
      bankTransaction: null,
      lines: [
        { debit: 140, credit: 0, account: { code: "627000", label: "Frais bancaires" } },
        { debit: 0, credit: 140, account: { code: "512", label: "Banque" } },
      ],
    } as never);
  });

  it("lie une transaction bancaire à une écriture BQUE existante si le montant 512 correspond", async () => {
    const result = await reconcileWithJournalEntry(SOCIETY_ID, TX_ID, JOURNAL_ID);

    expect(result.success).toBe(true);
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID, isReconciled: false, AND: { journalEntryId: null } },
      data: { isReconciled: true, journalEntryId: JOURNAL_ID },
    });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        entity: "BankTransaction",
        entityId: TX_ID,
      })
    );
  });

  it("refuse de lier une écriture BQUE si le montant banque ne correspond pas", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: JOURNAL_ID,
      journalType: "BQUE",
      status: "BROUILLON",
      isValidated: false,
      bankTransaction: null,
      lines: [
        { debit: 0, credit: 80, account: { code: "512", label: "Banque" } },
      ],
    } as never);

    const result = await reconcileWithJournalEntry(SOCIETY_ID, TX_ID, JOURNAL_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/montant/i);
    expect(prismaMock.bankTransaction.update).not.toHaveBeenCalled();
  });
});

// ─── Génération en masse des BQUE manquantes ────────────────────────────────

describe("generateMissingBankJournalEntries", () => {
  beforeEach(() => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      {
        ...buildTransaction({ id: "ctxbulk001", amount: -25, category: "frais_bancaires", journalEntryId: null }),
        reconciliations: [],
      },
      {
        ...buildTransaction({ id: "ctxbulk002", amount: 1200, category: "loyers", journalEntryId: null }),
        reconciliations: [],
      },
    ] as never);
    prismaMock.accountingAccount.upsert.mockResolvedValue({ id: "account-default" } as never);
    prismaMock.journalEntry.create
      .mockResolvedValueOnce({ id: "cjournalbulk1" } as never)
      .mockResolvedValueOnce({ id: "cjournalbulk2" } as never);
    prismaMock.bankTransaction.update.mockResolvedValue({} as never);
    // Transaction relue sous verrou dans la transaction de création (relecture R5).
    prismaMock.bankTransaction.findFirst.mockImplementation((async (args: { where: { id: string } }) => ({
      id: args.where.id, amount: 0, isReconciled: false, journalEntryId: null,
    })) as never);
  });

  it("génère les écritures BQUE manquantes pour les transactions du compte demandé", async () => {
    const result = await generateMissingBankJournalEntries(SOCIETY_ID, ACCOUNT_ID);

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ generated: 2, skipped: 0 });
    expect(prismaMock.bankTransaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          bankAccountId: ACCOUNT_ID,
          journalEntryId: null,
          bankAccount: { societyId: SOCIETY_ID },
        }),
      })
    );
    expect(prismaMock.journalEntry.create).toHaveBeenCalledTimes(2);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CREATE",
        entity: "JournalEntry",
        details: expect.objectContaining({
          action: "bulk_generate_missing_bque",
          generated: 2,
        }),
      })
    );
  });

  it("ignore les transactions à montant nul lors de la génération en masse", async () => {
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      {
        ...buildTransaction({ id: "ctxzero001", amount: 0, journalEntryId: null }),
        reconciliations: [],
      },
    ] as never);

    const result = await generateMissingBankJournalEntries(SOCIETY_ID, ACCOUNT_ID);

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ generated: 0, skipped: 1 });
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});

// ─── generateJournalEntry ─────────────────────────────────────────────────────

const JOURNAL_ID = "cjournal01";
const ACCOUNT_LINE_ID = "caccline01";

describe("generateJournalEntry", () => {
  const buildAccountRecord = (code: string) => ({
    id: ACCOUNT_LINE_ID, societyId: SOCIETY_ID, code, label: "Compte", type: "5",
  });

  beforeEach(() => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      ...buildTransaction(),
      amount: 500,
      reconciliations: [],
      bankAccount: { id: ACCOUNT_ID, societyId: SOCIETY_ID },
    } as never);
    prismaMock.accountingAccount.upsert.mockResolvedValue(buildAccountRecord("512") as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: JOURNAL_ID } as never);
  });

  it("erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);
    expect(r.success).toBe(false);
  });

  it("erreur si transaction introuvable", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue(null as never);
    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);
    expect(r.success).toBe(false);
    expect(r.error).toContain("introuvable");
  });

  it("génère une écriture comptable pour un encaissement", async () => {
    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(JOURNAL_ID);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ journalType: "BQUE" }),
      })
    );
    expect(prismaMock.bankTransaction.update).toHaveBeenCalledWith({
      where: { id: TX_ID },
      data: { journalEntryId: JOURNAL_ID },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/comptabilite");
    expect(revalidatePath).toHaveBeenCalledWith(`/banque/${ACCOUNT_ID}`);
    expect(revalidatePath).toHaveBeenCalledWith(`/banque/${ACCOUNT_ID}/rapprochement`);
  });

  it("retourne l'écriture bancaire déjà liée sans créer de doublon", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      ...buildTransaction(),
      amount: 500,
      journalEntryId: JOURNAL_ID,
      reconciliations: [],
      bankAccount: { id: ACCOUNT_ID, societyId: SOCIETY_ID },
    } as never);

    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);

    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(JOURNAL_ID);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("refuse de générer une écriture bancaire pour un montant nul", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      ...buildTransaction(),
      amount: 0,
      reconciliations: [],
      bankAccount: { id: ACCOUNT_ID, societyId: SOCIETY_ID },
    } as never);

    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/montant nul/i);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("génère une écriture pour un décaissement (montant négatif)", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      ...buildTransaction(),
      amount: -300,
      reconciliations: [],
      bankAccount: { id: ACCOUNT_ID, societyId: SOCIETY_ID },
    } as never);

    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);
    expect(r.success).toBe(true);
  });

  it("utilise le compte 627000 pour une transaction catégorisée frais bancaires", async () => {
    mockAccountsByCode();
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      ...buildTransaction(),
      amount: -25,
      category: "frais_bancaires",
      reconciliations: [],
      bankAccount: { id: ACCOUNT_ID, societyId: SOCIETY_ID },
    } as never);

    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);

    expect(r.success).toBe(true);
    expect(prismaMock.accountingAccount.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId_code: { societyId: SOCIETY_ID, code: "627000" } },
      })
    );
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lines: {
            create: expect.arrayContaining([
              expect.objectContaining({
                accountId: "account-627000",
                debit: 25,
                credit: 0,
              }),
              expect.objectContaining({
                accountId: "account-512",
                debit: 0,
                credit: 25,
              }),
            ]),
          },
        }),
      })
    );
  });

  it("génère une écriture à 3 lignes pour gestion tiers (lignes 375, 388-390)", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      ...buildTransaction(),
      amount: 460,
      label: "Virement net",
      reconciliations: [{
        payment: {
          invoice: { isThirdPartyManaged: true, managementFeeTTC: 40 },
        },
      }],
      bankAccount: { id: ACCOUNT_ID, societyId: SOCIETY_ID },
    } as never);

    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ journalType: "BQUE" }),
      })
    );
  });

  it("génère une écriture sans référence quand reference=null (B32 arm1 — ligne 432)", async () => {
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      ...buildTransaction(),
      amount: 500,
      reference: null,
      reconciliations: [],
      bankAccount: { id: ACCOUNT_ID, societyId: SOCIETY_ID },
    } as never);
    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);
    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ reference: undefined }),
      })
    );
  });

  it("retourne une erreur si rôle insuffisant pour generateJournalEntry (ligne 433)", async () => {
    mockAuthSession(UserRole.LECTURE);
    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans generateJournalEntry (lignes 434-435)", async () => {
    mockAuthSession(UserRole.COMPTABLE);
    prismaMock.bankTransaction.findFirst.mockRejectedValue(new Error("DB error"));
    const r = await generateJournalEntry(SOCIETY_ID, TX_ID);
    expect(r).toEqual({ success: false, error: "Erreur lors de la génération de l'écriture" });
  });
});
