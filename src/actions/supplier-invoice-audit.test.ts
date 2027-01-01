import { describe, it, expect, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/encryption", () => ({
  encrypt: vi.fn().mockReturnValue("encrypted"),
  decrypt: vi.fn().mockReturnValue("decrypted"),
}));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import {
  markSupplierInvoicePaid,
  updateSupplierInvoiceData,
  validateSupplierInvoice,
} from "./supplier-invoice";

// Scénarios chiffrés de l'audit A41, A42, A43 et A64 (15/12/2026).

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => name === "active-society-id" ? { value: SOCIETY_ID } : undefined }),
}));

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const INVOICE_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const ACCOUNT_ID = "clh3x2z4k0002qh8g7z1y2v3v";
const BANK_ACCOUNT_ID = "clh3x2z4k0003qh8g7z1y2v3w";

function invoice120(overrides: Record<string, unknown> = {}) {
  return {
    id: INVOICE_ID,
    societyId: SOCIETY_ID,
    status: "PENDING_REVIEW",
    fileUrl: "documents/f.pdf",
    supplierName: "Plomberie SARL",
    invoiceNumber: "F-1",
    invoiceDate: new Date("2026-03-10"),
    amountHT: 100,
    amountVAT: 20,
    amountTTC: 120,
    vatRate: 20,
    buildingId: "clh3x2z4k0010qh8g7z1y2v3a",
    accountingAccountId: ACCOUNT_ID,
    categoryId: null,
    chargeId: null,
    description: "Réparation",
    category: null,
    ...overrides,
  };
}

function makeTx(options: { claimed?: number; vatAccount?: { id: string } | null } = {}) {
  const tx = {
    fiscalYear: prismaMock.fiscalYear,
    supplierInvoice: {
      updateMany: vi.fn().mockResolvedValue({ count: options.claimed ?? 1 }),
      update: vi.fn().mockResolvedValue({}),
    },
    $executeRaw: vi.fn(),
    charge: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: "charge-1" }), update: vi.fn().mockResolvedValue({}) },
    accountingAccount: {
      findUnique: vi.fn().mockResolvedValue({ id: "acc-615", type: "6" }),
      findFirst: vi
        .fn()
        .mockResolvedValueOnce({ id: "acc-401" })
        .mockResolvedValueOnce(options.vatAccount === undefined ? { id: "acc-44566" } : options.vatAccount),
    },
    journalEntry: { create: vi.fn().mockResolvedValue({ id: "entry-1" }) },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(tx));
  return tx;
}

function createdLines(tx: ReturnType<typeof makeTx>) {
  return tx.journalEntry.create.mock.calls[0][0].data.lines.create as Array<{
    accountId: string;
    debit: number;
    credit: number;
  }>;
}

describe("A41 — écriture d'achat équilibrée", () => {
  it("HT non renseigné : HT déduit (120 − 20), écriture 100 + 20 / 120 au lieu de 140 / 120", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120({ amountHT: null }) as never);
    const tx = makeTx();

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(true);
    expect(createdLines(tx)).toEqual([
      expect.objectContaining({ accountId: "acc-615", debit: 100, credit: 0 }),
      expect.objectContaining({ accountId: "acc-44566", debit: 20, credit: 0 }),
      expect.objectContaining({ accountId: "acc-401", debit: 0, credit: 120 }),
    ]);
  });

  it("compte de TVA absent (société assujettie) : validation refusée, aucune écriture 100 / 120", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120() as never);
    prismaMock.society.findUnique.mockResolvedValue({ vatRegime: "TVA" } as never);
    const tx = makeTx({ vatAccount: null });

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Compte de TVA déductible 44566 introuvable/);
    expect(tx.journalEntry.create).not.toHaveBeenCalled();
  });

  it("société en franchise en base : TVA incluse dans la charge (120 / 120), aucun compte de TVA exigé", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120() as never);
    prismaMock.society.findUnique.mockResolvedValue({ vatRegime: "FRANCHISE" } as never);
    const tx = makeTx({ vatAccount: null });

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(true);
    expect(createdLines(tx)).toEqual([
      expect.objectContaining({ accountId: "acc-615", debit: 120, credit: 0 }),
      expect.objectContaining({ accountId: "acc-401", debit: 0, credit: 120 }),
    ]);
    // Le compte de TVA n'est même pas recherché.
    expect(tx.accountingAccount.findFirst).toHaveBeenCalledTimes(1);
  });

  it("HT + TVA différent du TTC : validation refusée avant toute transaction", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120({ amountHT: 120 }) as never);

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Montants incohérents/);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});

describe("Rattrapage du 17/12/2026 — jamais de facture validée sans écriture d'achat", () => {
  it("compte fournisseur 401 absent : validation refusée, ni charge ni écriture, statut annulé avec la transaction", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120({ categoryId: "cat-1" }) as never);
    prismaMock.society.findUnique.mockResolvedValue({ vatRegime: "FRANCHISE" } as never);
    const tx = makeTx();
    tx.accountingAccount.findFirst = vi.fn().mockResolvedValue(null);

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Compte fournisseur 401 introuvable/);
    expect(tx.charge.create).not.toHaveBeenCalled();
    expect(tx.journalEntry.create).not.toHaveBeenCalled();
    expect(tx.supplierInvoice.update).not.toHaveBeenCalled();
  });

  it("compte de charge introuvable (catégorie sans compte) : validation refusée", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      invoice120({ accountingAccountId: null, categoryId: "cat-1", category: { name: "Divers", nature: "NON_RECUPERABLE" } }) as never
    );
    const tx = makeTx();
    tx.accountingAccount.findFirst = vi.fn().mockResolvedValue(null);

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Compte de charge introuvable/);
    expect(tx.journalEntry.create).not.toHaveBeenCalled();
  });
});

describe("A42 — validation concurrente", () => {
  it("interrompt la validation fournisseur avant toute écriture si la facture existe dans la GED", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const invoice = invoice120({ categoryId: "cat-1", updatedAt: new Date(1) });
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice as never);
    const tx = makeTx();
    tx.charge.findMany.mockResolvedValue([
      { id: "c1", description: "Syndic", buildingId: invoice.buildingId, invoiceUrl: "/documents?documentId=d", amount: 80, isPaid: true },
      { id: "c2", description: "Travaux", buildingId: "autre", invoiceUrl: "/documents?documentId=d", amount: 40, isPaid: true },
    ]);
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.duplicate?.id).toBe("c1");
    expect(result.error).toContain("réglée");
    expect(tx.charge.create).not.toHaveBeenCalled();
    expect(tx.journalEntry.create).not.toHaveBeenCalled();
    prismaMock.supplierInvoice.findFirst.mockResolvedValue({ ...invoice, updatedAt: new Date(2) } as never);
    const changed = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID, result.duplicate!.token);
    expect(changed.error).toContain("modifiée");
    expect(tx.supplierInvoice.updateMany).toHaveBeenCalledOnce();
  });

  it("passe le statut par mise à jour conditionnelle avant la charge et l'écriture", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120({ categoryId: "cat-1" }) as never);
    const tx = makeTx();

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(true);
    expect(tx.supplierInvoice.updateMany).toHaveBeenCalledWith({
      where: { id: INVOICE_ID, societyId: SOCIETY_ID, status: "PENDING_REVIEW", pendingBankRequestId: null },
      data: expect.objectContaining({ status: "VALIDATED" }),
    });
    const claimOrder = tx.supplierInvoice.updateMany.mock.invocationCallOrder[0];
    expect(claimOrder).toBeLessThan(tx.charge.create.mock.invocationCallOrder[0]);
    expect(claimOrder).toBeLessThan(tx.journalEntry.create.mock.invocationCallOrder[0]);
  });

  it("le perdant (count = 0) reçoit « Cette facture a déjà été validée ou modifiée. Rechargez la page. » et ne crée ni charge ni écriture", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    // Les deux requêtes ont lu la facture en attente avant que l'une ne la valide.
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120({ categoryId: "cat-1" }) as never);
    const tx = makeTx({ claimed: 0 });

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result).toEqual({ success: false, error: "Cette facture a déjà été validée ou modifiée. Rechargez la page." });
    expect(tx.charge.create).not.toHaveBeenCalled();
    expect(tx.journalEntry.create).not.toHaveBeenCalled();
    expect(tx.supplierInvoice.update).not.toHaveBeenCalled();
  });
});

describe("A43 — marquage « payée » concurrent", () => {
  const paidInput = { invoiceId: INVOICE_ID, paidAt: "2026-04-01", bankAccountId: BANK_ACCOUNT_ID, reference: "VIR-1" };

  function makePayTx(claimed: number) {
    const tx = {
      $queryRaw:vi.fn(),
      fiscalYear: prismaMock.fiscalYear,
      bankTransaction:{findMany:vi.fn().mockResolvedValue([])},
      supplierInvoice: {
        findMany:vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: claimed }),
        update: vi.fn().mockResolvedValue({}),
      },
      charge: { update: vi.fn().mockResolvedValue({}) },
      accountingAccount: {
        findFirst: vi.fn().mockResolvedValueOnce({ id: "acc-401" }).mockResolvedValueOnce({ id: "acc-512" }),
      },
      journalEntry: { create: vi.fn().mockResolvedValue({ id: "bque-1" }) },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(tx));
    return tx;
  }

  it("passe VALIDATED → PAID par mise à jour conditionnelle avant l'écriture bancaire", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      invoice120({ status: "VALIDATED", chargeId: "charge-1" }) as never
    );
    const tx = makePayTx(1);

    prismaMock.bankAccount.count.mockResolvedValue(1);
    const result = await markSupplierInvoicePaid(SOCIETY_ID, paidInput);

    expect(result).toEqual({ success: true, data: { bankJournalEntryId: "bque-1" } });
    expect(tx.supplierInvoice.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: INVOICE_ID, societyId: SOCIETY_ID, status: "VALIDATED",OR:expect.any(Array) }),
      data: expect.objectContaining({ status: "PAID" }),
    });
    expect(tx.supplierInvoice.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.journalEntry.create.mock.invocationCallOrder[0]
    );
  });

  it("le perdant (count = 0) ne crée pas de deuxième écriture bancaire", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      invoice120({ status: "VALIDATED", chargeId: "charge-1" }) as never
    );
    const tx = makePayTx(0);

    prismaMock.bankAccount.count.mockResolvedValue(1);
    const result = await markSupplierInvoicePaid(SOCIETY_ID, paidInput);

    expect(result).toEqual({ success: false, error: "Cette facture a déjà été marquée comme payée" });
    expect(tx.journalEntry.create).not.toHaveBeenCalled();
    expect(tx.charge.update).not.toHaveBeenCalled();
  });
});

describe("A64 — facture validée non modifiable", () => {
  it("refuse de passer une facture validée de 120 € à 240 €", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      invoice120({ status: "VALIDATED", chargeId: "charge-1", journalEntryId: "entry-1" }) as never
    );

    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, amountTTC: 240, amountHT: 200, amountVAT: 40 });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^Facture validée : les montants/);
    expect(prismaMock.supplierInvoice.update).not.toHaveBeenCalled();
    expect(prismaMock.supplierInvoice.updateMany).not.toHaveBeenCalled();
  });

  it("accepte les champs non financiers d'une facture validée, et les montants renvoyés à l'identique", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120({ status: "VALIDATED" }) as never);
    prismaMock.supplierInvoice.update.mockResolvedValue({} as never);

    const result = await updateSupplierInvoiceData(SOCIETY_ID, {
      id: INVOICE_ID,
      description: "Réparation fuite cuisine",
      amountTTC: 120,
      invoiceDate: "2026-03-10",
    });

    expect(result.success).toBe(true);
    const data = prismaMock.supplierInvoice.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.description).toBe("Réparation fuite cuisine");
    expect(data).not.toHaveProperty("amountTTC");
    expect(data).not.toHaveProperty("invoiceDate");
  });

  it("une validation intervenue après la lecture fait échouer la modification des montants (count = 0)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120() as never);
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 0 } as never);

    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, amountTTC: 240 });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^Facture validée/);
    expect(prismaMock.supplierInvoice.update).not.toHaveBeenCalled();
  });
});

describe("Relecture A294 (A2) — exercice verrouillé dans la transaction qui crée l'écriture", () => {
  function lockingTx(isClosed: boolean, extra: Record<string, unknown>) {
    const tx = {
      fiscalYear: prismaMock.fiscalYear,
      $queryRaw: vi.fn().mockResolvedValue([{ isClosed }]),
      bankTransaction:{findMany:vi.fn().mockResolvedValue([])},
      supplierInvoice: {
        findMany:vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({}),
      },
      $executeRaw: vi.fn(),
      charge: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: "charge-1" }), update: vi.fn().mockResolvedValue({}) },
      journalEntry: { create: vi.fn().mockResolvedValue({ id: "entry-1" }) },
      ...extra,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(tx));
    return tx;
  }

  function lockSql(tx: { $queryRaw: ReturnType<typeof vi.fn> }) {
    return (tx.$queryRaw.mock.calls[0]?.[0] as string[]).join("?");
  }

  it("validation : FOR SHARE pris sur le client de la transaction, avant l'écriture d'achat", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120() as never);
    const tx = lockingTx(false, {
      accountingAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: "acc-615", type: "6" }),
        findFirst: vi.fn().mockResolvedValueOnce({ id: "acc-401" }).mockResolvedValueOnce({ id: "acc-44566" }),
      },
    });

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(true);
    expect(lockSql(tx)).toMatch(/FOR SHARE/);
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.journalEntry.create.mock.invocationCallOrder[0]);
  });

  it("validation : exercice clôturé entre-temps (relu sous verrou) → refus, ni statut ni écriture", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120() as never);
    const tx = lockingTx(true, { accountingAccount: { findUnique: vi.fn(), findFirst: vi.fn() } });

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result).toEqual({ success: false, error: "Impossible de créer une écriture dans un exercice clôturé" });
    expect(tx.supplierInvoice.updateMany).not.toHaveBeenCalled();
    expect(tx.journalEntry.create).not.toHaveBeenCalled();
  });

  it("paiement : FOR SHARE pris dans la transaction ; exercice clos relu sous verrou → refus", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(invoice120({ status: "VALIDATED" }) as never);
    const paidInput = { invoiceId: INVOICE_ID, paidAt: "2026-04-01", bankAccountId: BANK_ACCOUNT_ID };

    const open = lockingTx(false, {
      accountingAccount: {
        findFirst: vi.fn().mockResolvedValueOnce({ id: "acc-401" }).mockResolvedValueOnce({ id: "acc-512" }),
      },
    });
    prismaMock.bankAccount.count.mockResolvedValue(1);
    expect((await markSupplierInvoicePaid(SOCIETY_ID, paidInput)).success).toBe(true);
    expect(lockSql(open)).toMatch(/FOR SHARE/);
    expect(open.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(open.journalEntry.create.mock.invocationCallOrder[0]);

    const closed = lockingTx(true, { accountingAccount: { findFirst: vi.fn() } });
    expect(await markSupplierInvoicePaid(SOCIETY_ID, paidInput)).toEqual({
      success: false,
      error: "Impossible de créer une écriture dans un exercice clôturé",
    });
    expect(closed.supplierInvoice.updateMany).not.toHaveBeenCalled();
    expect(closed.journalEntry.create).not.toHaveBeenCalled();
  });
});
