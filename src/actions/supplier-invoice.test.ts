import { beforeEach, describe, it, expect, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/encryption", () => ({
  encrypt: vi.fn().mockReturnValue("encrypted"),
  decrypt: vi.fn().mockReturnValue("decrypted"),
}));
vi.mock("@/lib/qonto", () => ({ createQontoTransfer: vi.fn().mockResolvedValue({ id: "qonto-1" }) }));
const ibanCheck = vi.hoisted(() => ({ assertSupplierIbanCleared: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/supplier-iban-check", () => ibanCheck);

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import {
  uploadSupplierInvoice,
  getSupplierInvoicesPaginated,
  getSupplierInvoiceById,
  updateSupplierInvoiceData,
  validateSupplierInvoice,
  rejectSupplierInvoice,
  markSupplierInvoicePaid,
  initiateQontoPayment,
  getSupplierPaymentDashboard,
} from "./supplier-invoice";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => name === "active-society-id" ? selected ? { value: selected } : undefined : undefined }),
}));

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
let selected: string | undefined = SOCIETY_ID;
const INVOICE_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const ACCOUNT_ID = "clh3x2z4k0002qh8g7z1y2v3v";
const BANK_ACCOUNT_ID = "clh3x2z4k0003qh8g7z1y2v3w";

function makeInvoice(overrides = {}) {
  return {
    id: INVOICE_ID,
    societyId: SOCIETY_ID,
    status: "PENDING_REVIEW",
    fileName: "facture.pdf",
    storagePath: "uploads/facture.pdf",
    fileUrl: "https://cdn.example.com/facture.pdf",
    fileSize: 12345,
    supplierName: "Fournisseur SAS",
    invoiceNumber: "INV-001",
    invoiceDate: new Date("2025-01-15"),
    amountHT: 1000,
    amountTTC: 1200,
    amountVAT: 200,
    buildingId: "clh3x2z4k0010qh8g7z1y2v3a",
    accountingAccountId: ACCOUNT_ID,
    categoryId: null,
    chargeId: null,
    reference: "FINV-123",
    ...overrides,
  };
}

const validUploadInput = {
  fileName: "facture.pdf",
  storagePath: `documents/${SOCIETY_ID}/supplier-invoices/1700000000000_facture.pdf`,
  fileUrl: `documents/${SOCIETY_ID}/supplier-invoices/1700000000000_facture.pdf`,
  fileSize: 12345,
};

const validPaidInput = {
  invoiceId: INVOICE_ID,
  paidAt: "2025-02-01",
  bankAccountId: BANK_ACCOUNT_ID,
  reference: "VIR-001",
};

describe("uploadSupplierInvoice", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await uploadSupplierInvoice(SOCIETY_ID, validUploadInput);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si validation Zod échoue (nom fichier vide)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await uploadSupplierInvoice(SOCIETY_ID, { ...validUploadInput, fileName: "" });
    expect(result.success).toBe(false);
  });

  it("crée la facture fournisseur avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.create.mockResolvedValue(makeInvoice() as never);

    const result = await uploadSupplierInvoice(SOCIETY_ID, validUploadInput);
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe(INVOICE_ID);
    expect(prismaMock.supplierInvoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "PENDING_REVIEW", source: "manual_upload" }),
      })
    );
  });

  it("retourne une erreur ForbiddenError (lignes 72-73)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await uploadSupplierInvoice(SOCIETY_ID, validUploadInput);
    expect(result.success).toBe(false);
  });

  it.each([
    ["d'une autre société", "documents/autre-societe/supplier-invoices/1_facture.pdf"],
    ["hors dossier des factures", `documents/${SOCIETY_ID}/general/1_facture.pdf`],
    ["avec traversée encodée", `documents/${SOCIETY_ID}/supplier-invoices/%2e%2e/%2e%2e/autre/x.pdf`],
  ])("refuse un chemin de fichier %s sans rien créer", async (_label, storagePath) => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await uploadSupplierInvoice(SOCIETY_ID, { ...validUploadInput, storagePath });
    expect(result).toEqual({ success: false, error: "Fichier de facture invalide" });
    expect(prismaMock.supplierInvoice.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur generique si la BDD echoue (ligne 74)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.create.mockRejectedValue(new Error("DB crash"));
    const result = await uploadSupplierInvoice(SOCIETY_ID, validUploadInput);
    expect(result.success).toBe(false);
    expect(result.error).toContain("upload");
  });
});

describe("getSupplierInvoicesPaginated", () => {
  it.each(["LECTURE", "COMPTABLE"] as const)("refuse les lectures détaillées au rôle %s", async role => {
    mockAuthSession(role, SOCIETY_ID);
    expect(await getSupplierInvoicesPaginated(SOCIETY_ID)).toEqual({ data: [], total: 0 });
    expect(await getSupplierInvoiceById(SOCIETY_ID, INVOICE_ID)).toBeNull();
    expect(prismaMock.supplierInvoice.findMany).not.toHaveBeenCalled();
    expect(prismaMock.supplierInvoice.findFirst).not.toHaveBeenCalled();
  });
  it("retourne { data: [], total: 0 } si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getSupplierInvoicesPaginated(SOCIETY_ID);
    expect(result.data).toEqual([]);
    expect(result.total).toBe(0);
  });

  it("retourne les factures paginées", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findMany.mockResolvedValue([makeInvoice()] as never);
    prismaMock.supplierInvoice.count.mockResolvedValue(1 as never);

    const result = await getSupplierInvoicesPaginated(SOCIETY_ID, { page: 1, pageSize: 20 });
    expect(result.data).toHaveLength(1);
    expect(result.total).toBe(1);
  });

  it("filtre par status (ligne 103)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findMany.mockResolvedValue([] as never);
    prismaMock.supplierInvoice.count.mockResolvedValue(0 as never);
    await getSupplierInvoicesPaginated(SOCIETY_ID, { status: "VALIDATED" });
    expect(prismaMock.supplierInvoice.findMany).toHaveBeenCalled();
  });

  it("filtre par buildingId (ligne 104)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findMany.mockResolvedValue([] as never);
    prismaMock.supplierInvoice.count.mockResolvedValue(0 as never);
    await getSupplierInvoicesPaginated(SOCIETY_ID, { buildingId: "bld-1" });
    expect(prismaMock.supplierInvoice.findMany).toHaveBeenCalled();
  });

  it("filtre par recherche texte (lignes 107-108)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findMany.mockResolvedValue([] as never);
    prismaMock.supplierInvoice.count.mockResolvedValue(0 as never);
    await getSupplierInvoicesPaginated(SOCIETY_ID, { search: "fournisseur" });
    expect(prismaMock.supplierInvoice.findMany).toHaveBeenCalled();
  });
});

describe("getSupplierInvoiceById", () => {
  it("retourne null si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getSupplierInvoiceById(SOCIETY_ID, INVOICE_ID);
    expect(result).toBeNull();
  });

  it("retourne la facture si trouvée", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice() as never);

    const result = await getSupplierInvoiceById(SOCIETY_ID, INVOICE_ID);
    expect(prismaMock.supplierInvoice.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: INVOICE_ID, societyId: SOCIETY_ID,
        OR: [{ bankAccountId: null }, { bankAccount: { societyId: SOCIETY_ID } }],
      },
    }));
    expect(result?.id).toBe(INVOICE_ID);
  });
});

describe("getSupplierPaymentDashboard", () => {
  it("retourne les indicateurs de paiement fournisseurs pour la société", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.aggregate
      .mockResolvedValueOnce({ _sum: { amountTTC: 3200 } } as never)
      .mockResolvedValueOnce({ _sum: { amountTTC: 900 } } as never)
      .mockResolvedValueOnce({ _sum: { amountTTC: 1200 } } as never)
      .mockResolvedValueOnce({ _sum: { amountTTC: 700 } } as never);
    prismaMock.supplierInvoice.count
      .mockResolvedValueOnce(4 as never)
      .mockResolvedValueOnce(1 as never)
      .mockResolvedValueOnce(2 as never)
      .mockResolvedValueOnce(1 as never);

    const result = await getSupplierPaymentDashboard(SOCIETY_ID, new Date("2026-05-02T00:00:00.000Z"));

    expect(result).toEqual({
      totalToPayAmount: 3200,
      totalToPayCount: 4,
      overdueAmount: 900,
      overdueCount: 1,
      dueSoonAmount: 1200,
      dueSoonCount: 2,
      submittedAmount: 700,
      submittedCount: 1,
    });
    expect(prismaMock.supplierInvoice.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          societyId: SOCIETY_ID,
          status: "VALIDATED",
          NOT: { charge: { isPaid: true } },
          OR: expect.arrayContaining([{ paymentStatus: null }]),
        }),
      })
    );
    expect(prismaMock.supplierInvoice.count).toHaveBeenCalledTimes(4);
  });

  it("retourne des zéros si l'utilisateur n'a pas accès à la société", async () => {
    mockUnauthenticated();

    const result = await getSupplierPaymentDashboard(SOCIETY_ID);

    expect(result.totalToPayAmount).toBe(0);
    expect(result.overdueCount).toBe(0);
    expect(prismaMock.supplierInvoice.aggregate).not.toHaveBeenCalled();
  });

  it("filtre les indicateurs par comptes bancaires fournisseurs", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.aggregate.mockResolvedValue({ _sum: { amountTTC: 0 } } as never);
    prismaMock.supplierInvoice.count.mockResolvedValue(0 as never);

    await getSupplierPaymentDashboard(SOCIETY_ID, new Date("2026-05-02T00:00:00.000Z"), {
      bankAccountIds: ["bank-1", "bank-2"],
    });

    expect(prismaMock.supplierInvoice.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          bankAccountId: { in: ["bank-1", "bank-2"] },
        }),
      })
    );
    expect(prismaMock.supplierInvoice.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          bankAccountId: { in: ["bank-1", "bank-2"] },
        }),
      })
    );
  });
});

describe("updateSupplierInvoiceData", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, supplierName: "Test" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si facture introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(null);

    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, supplierName: "Test" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("met à jour les données avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice() as never);
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 1 } as never);

    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, supplierName: "Nouveau fournisseur" });
    expect(result.success).toBe(true);
    // Champ financier modifié : mise à jour conditionnelle au statut éditable.
    expect(prismaMock.supplierInvoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ["PENDING_REVIEW", "REJECTED"] } }),
        data: expect.objectContaining({ supplierName: "Nouveau fournisseur" }),
      })
    );
  });

  it.each(["PENDING_REVIEW", "VALIDATED"])("refuse un IBAN sans authentification (%s)", async status => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({ status }) as never);
    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, supplierIban: "FR7630006000011234567890189" });
    expect(result.success).toBe(false);
    expect(prismaMock.supplierInvoice.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.supplierInvoice.update).not.toHaveBeenCalled();
  });

  it("retourne une erreur Zod si id invalide (lignes 230-232)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: "not-a-cuid", supplierName: "Test" });
    expect(result.success).toBe(false);
  });

  it("met a jour les champs de date (lignes 254-263)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice() as never);
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 1 } as never);
    const result = await updateSupplierInvoiceData(SOCIETY_ID, {
      id: INVOICE_ID,
      invoiceDate: "2026-01-15",
      dueDate: "2026-02-15",
      periodStart: "2026-01-01",
      periodEnd: "2026-01-31",
    });
    expect(result.success).toBe(true);
    expect(prismaMock.supplierInvoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ invoiceDate: expect.any(Date) }) })
    );
  });

  it("retourne une erreur ForbiddenError (lignes 284-285)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, supplierName: "Test" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue (ligne 286)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockRejectedValue(new Error("DB crash"));
    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, supplierName: "Test" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("jour");
  });
});

describe("validateSupplierInvoice", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si facture introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(null);

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si la facture n'est pas en PENDING_REVIEW", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({ status: "VALIDATED" }) as never);

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/révision/);
  });

  it("retourne une erreur si aucun immeuble associé", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({ buildingId: null }) as never);

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/immeuble/);
  });

  it("retourne une erreur si montant TTC manquant", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({ amountTTC: null }) as never);

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/TTC/);
  });

  it("retourne une erreur si aucun compte comptable ni catégorie", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({ accountingAccountId: null, categoryId: null }) as never
    );

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/compte comptable/);
  });

  it("valide une facture fournisseur et retourne chargeId et journalEntryId", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({
        status: "PENDING_REVIEW",
        buildingId: "building-1",
        accountingAccountId: ACCOUNT_ID,
        amountTTC: 1200,
        supplierName: "Fournisseur SA",
        invoiceDate: new Date("2026-04-01"),
      }) as never
    );
    prismaMock.$transaction.mockResolvedValue({ chargeId: null, journalEntryId: "journal-1" } as never);

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ chargeId: null, journalEntryId: "journal-1" });
  });

  it("retourne une erreur Zod si invoiceId invalide (lignes 301-303)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await validateSupplierInvoice(SOCIETY_ID, "not-a-cuid");
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si supplierName manquant (ligne 321)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({ supplierName: null, invoiceDate: new Date("2026-04-01") }) as never
    );
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("fournisseur");
  });

  it("retourne une erreur si invoiceDate manquante (ligne precedant 321)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({ supplierName: "Fournisseur SA", invoiceDate: null }) as never
    );
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("date");
  });

  it("valide avec categoryId et cree une charge via transaction (lignes 326-328, 346+)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({
        status: "PENDING_REVIEW",
        buildingId: "bld-1",
        categoryId: "cat-1",
        accountingAccountId: null,
        amountTTC: 1200,
        amountHT: 1000,
        amountVAT: 200,
        supplierName: "Fournisseur SA",
        invoiceDate: new Date("2026-04-01"),
        description: "Desc",
      }) as never
    );
    const mockAccount60 = { id: "acc-60" };
    const mockAccount401 = { id: "acc-401" };
    const mockAccount445 = { id: "acc-445" };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        fiscalYear: prismaMock.fiscalYear,
        $executeRaw: vi.fn(),
        charge: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: "charge-1" }) },
        accountingAccount: {
          findUnique: vi.fn().mockResolvedValue(null),
          findFirst: vi.fn()
            .mockResolvedValueOnce(mockAccount60)
            .mockResolvedValueOnce(mockAccount401)
            .mockResolvedValueOnce(mockAccount445),
        },
        journalEntry: { create: vi.fn().mockResolvedValue({ id: "journal-1" }) },
        supplierInvoice: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return fn(tx);
    });
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(result.data?.chargeId).toBe("charge-1");
  });

  it("résout un compte comptable métier depuis la catégorie si aucun compte n'est sélectionné", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({
        status: "PENDING_REVIEW",
        buildingId: "bld-1",
        categoryId: "cat-teom",
        accountingAccountId: null,
        category: {
          name: "TEOM (Taxe ordures ménagères)",
          nature: "RECUPERABLE",
        },
        amountTTC: 1200,
        amountHT: 1200,
        amountVAT: 0,
        supplierName: "Trésor public",
        invoiceDate: new Date("2026-04-01"),
      }) as never
    );
    const findFirst = vi.fn()
      .mockResolvedValueOnce({ id: "acc-6352" })
      .mockResolvedValueOnce({ id: "acc-401" });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        fiscalYear: prismaMock.fiscalYear,
        $executeRaw: vi.fn(),
        charge: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: "charge-1" }) },
        accountingAccount: {
          findUnique: vi.fn().mockResolvedValue(null),
          findFirst,
        },
        journalEntry: { create: vi.fn().mockResolvedValue({ id: "journal-1" }) },
        supplierInvoice: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return fn(tx);
    });

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(true);
    expect(findFirst).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({ code: { startsWith: "6352" } }),
      })
    );
  });

  it("valide des travaux immobilisés en classe 2 sans créer de charge locative", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({
        status: "PENDING_REVIEW",
        buildingId: "bld-1",
        categoryId: null,
        accountingAccountId: ACCOUNT_ID,
        amountTTC: 1200,
        amountHT: 1000,
        amountVAT: 200,
        supplierName: "AJ Service",
        invoiceDate: new Date("2026-02-11"),
        description: "Travaux immobilisés",
      }) as never
    );
    const chargeCreate = vi.fn();
    const journalCreate = vi.fn().mockResolvedValue({ id: "journal-immob" });
    const supplierUpdate = vi.fn().mockResolvedValue({});
    const findFirst = vi.fn()
      .mockResolvedValueOnce({ id: "acc-401" })
      .mockResolvedValueOnce({ id: "acc-44562" });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        fiscalYear: prismaMock.fiscalYear,
        $executeRaw: vi.fn(),
        charge: { findMany: vi.fn().mockResolvedValue([]), create: chargeCreate },
        accountingAccount: {
          findUnique: vi.fn().mockResolvedValue({ id: "acc-213", type: "2" }),
          findFirst,
        },
        journalEntry: { create: journalCreate },
        supplierInvoice: { update: supplierUpdate, updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return fn(tx);
    });

    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ chargeId: null, journalEntryId: "journal-immob" });
    expect(chargeCreate).not.toHaveBeenCalled();
    expect(findFirst).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({ code: { startsWith: "44562" } }),
      })
    );
    expect(journalCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lines: {
            create: expect.arrayContaining([
              expect.objectContaining({ accountId: "acc-213", debit: 1000, credit: 0 }),
              expect.objectContaining({ accountId: "acc-44562", debit: 200, credit: 0 }),
              expect.objectContaining({ accountId: "acc-401", debit: 0, credit: 1200 }),
            ]),
          },
        }),
      })
    );
  });

  it("retourne une erreur ForbiddenError (lignes 444-445)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue (ligne 446)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockRejectedValue(new Error("DB crash"));
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("validation");
  });
});

describe("rejectSupplierInvoice", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await rejectSupplierInvoice(SOCIETY_ID, INVOICE_ID, "Doublon");
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si raison vide", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await rejectSupplierInvoice(SOCIETY_ID, INVOICE_ID, "");
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si facture introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(null);

    const result = await rejectSupplierInvoice(SOCIETY_ID, INVOICE_ID, "Facture invalide");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("rejette la facture avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice() as never);
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 1 });

    const result = await rejectSupplierInvoice(SOCIETY_ID, INVOICE_ID, "Doublon");
    expect(result.success).toBe(true);
    expect(prismaMock.supplierInvoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "REJECTED", rejectionReason: "Doublon" }) })
    );
  });

  it("retourne une erreur ForbiddenError (lignes 496-497)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await rejectSupplierInvoice(SOCIETY_ID, INVOICE_ID, "Doublon");
    expect(result.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue (ligne 498)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockRejectedValue(new Error("DB crash"));
    const result = await rejectSupplierInvoice(SOCIETY_ID, INVOICE_ID, "Doublon");
    expect(result.success).toBe(false);
    expect(result.error).toContain("rejet");
  });
});

// ── initiateQontoPayment ───────────────────────────────────────────────────────

function makeQontoBankAccount(overrides = {}) {
  return {
    id: BANK_ACCOUNT_ID,
    societyId: SOCIETY_ID,
    qontoAccountId: "qonto-account-abc",
    connection: {
      id: "conn-1",
      provider: "QONTO",
      qontoSlugEncrypted: "encrypted-slug",
      qontoSecretKeyEncrypted: "encrypted-secret",
    },
    ...overrides,
  };
}

function makeValidatedInvoice(overrides = {}) {
  return {
    ...makeInvoice({ status: "VALIDATED" }),
    supplierIbanEncrypted: "encrypted-iban",
    supplierBic: "QNTOFRP1XXX",
    description: "Travaux plomberie",
    ...overrides,
  };
}

describe("initiateQontoPayment", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si la facture est introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(null);

    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si la facture n'est pas validée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({ status: "PENDING_REVIEW" }) as never);

    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/valid/);
  });

  it("retourne une erreur si l'IBAN du fournisseur est absent", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeValidatedInvoice({ supplierIbanEncrypted: null }) as never
    );

    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/IBAN/);
  });

  it("retourne une erreur si le compte bancaire est introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeValidatedInvoice() as never);
    prismaMock.bankAccount.findFirst.mockResolvedValue(null);

    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Compte bancaire introuvable/);
  });

  it("retourne une erreur si le compte n'est pas de type Qonto", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeValidatedInvoice() as never);
    prismaMock.bankAccount.findFirst.mockResolvedValue(
      makeQontoBankAccount({ connection: { id: "conn-1", provider: "GOCARDLESS", qontoSlugEncrypted: null, qontoSecretKeyEncrypted: null } }) as never
    );

    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Qonto/);
  });

  it("retourne une erreur si identifiants Qonto manquants (ligne 665)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeValidatedInvoice() as never);
    prismaMock.bankAccount.findFirst.mockResolvedValue(
      makeQontoBankAccount({ connection: { id: "conn-1", provider: "QONTO", qontoSlugEncrypted: null, qontoSecretKeyEncrypted: null } }) as never
    );
    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("manquants");
  });

  it("retourne une erreur si qontoAccountId manquant (ligne 668)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeValidatedInvoice() as never);
    prismaMock.bankAccount.findFirst.mockResolvedValue(
      makeQontoBankAccount({ qontoAccountId: null }) as never
    );
    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("Identifiant de compte");
  });

  it("refuse un virement sur une charge déjà réglée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeValidatedInvoice({ charge: { isPaid: true } }) as never);
    expect((await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID)).error).toMatch(/déjà réglée/);
    expect(prismaMock.supplierInvoice.updateMany).not.toHaveBeenCalled();
  });

  it("initie le virement Qonto avec succès", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeValidatedInvoice() as never);
    prismaMock.bankAccount.findFirst.mockResolvedValue(makeQontoBankAccount() as never);
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.supplierInvoice.update.mockResolvedValue(makeValidatedInvoice({ qontoTransferId: "qonto-1" }) as never);

    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(true);
    expect(result.data?.qontoTransferId).toBe("qonto-1");
    expect(prismaMock.supplierInvoice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paymentMethod: "QONTO", paymentStatus: "SUBMITTED", qontoTransferId: "qonto-1" }),
      })
    );
  });
});

describe("markSupplierInvoicePaid", () => {
  beforeEach(() => { prismaMock.bankAccount.count.mockResolvedValue(1); });
  it("refuse un compte hors société avant le règlement", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({ status: "VALIDATED" }) as never);
    prismaMock.bankAccount.count.mockResolvedValue(0);
    expect((await markSupplierInvoicePaid(SOCIETY_ID, validPaidInput)).success).toBe(false);
    expect(prismaMock.bankAccount.count).toHaveBeenCalledWith({
      where: { id: validPaidInput.bankAccountId, societyId: SOCIETY_ID },
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await markSupplierInvoicePaid(SOCIETY_ID, validPaidInput);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si facture introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(null);

    const result = await markSupplierInvoicePaid(SOCIETY_ID, validPaidInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si la facture n'est pas validée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({ status: "PENDING_REVIEW" }) as never);

    const result = await markSupplierInvoicePaid(SOCIETY_ID, validPaidInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/valid/);
  });

  it("marque la facture comme payée avec succès", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({ status: "VALIDATED" }) as never);
    prismaMock.$transaction.mockResolvedValue({ bankJournalEntryId: null } as never);

    const result = await markSupplierInvoicePaid(SOCIETY_ID, validPaidInput);

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ bankJournalEntryId: null });
  });

  it("retourne une erreur Zod si invoiceId invalide (lignes 513-515)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const result = await markSupplierInvoicePaid(SOCIETY_ID, { ...validPaidInput, invoiceId: "not-a-cuid" });
    expect(result.success).toBe(false);
  });

  it("execute la transaction avec comptes et cree l'ecriture BQUE (lignes 529-595)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({ status: "VALIDATED", amountTTC: 1200, chargeId: "charge-1" }) as never
    );
    const mockAccount401 = { id: "acc-401" };
    const mockAccount512 = { id: "acc-512" };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        $queryRaw:vi.fn(),bankTransaction:{findMany:vi.fn().mockResolvedValue([])},
        fiscalYear: prismaMock.fiscalYear,
        accountingAccount: {
          findFirst: vi.fn()
            .mockResolvedValueOnce(mockAccount401)
            .mockResolvedValueOnce(mockAccount512),
        },
        journalEntry: { create: vi.fn().mockResolvedValue({ id: "bque-1" }) },
        charge: { update: vi.fn().mockResolvedValue({}) },
        supplierInvoice: { findMany: vi.fn().mockResolvedValue([]), update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return fn(tx);
    });
    const result = await markSupplierInvoicePaid(SOCIETY_ID, validPaidInput);
    expect(result.success).toBe(true);
    expect(result.data?.bankJournalEntryId).toBe("bque-1");
  });

  it("retourne une erreur ForbiddenError dans markSupplierInvoicePaid (lignes 615-616)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await markSupplierInvoicePaid(SOCIETY_ID, validPaidInput);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue dans markSupplierInvoicePaid (ligne 617)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockRejectedValue(new Error("DB crash"));
    const result = await markSupplierInvoicePaid(SOCIETY_ID, validPaidInput);
    expect(result.success).toBe(false);
    expect(result.error).toContain("pay");
  });
  it("retourne une erreur si amountTTC est null dans initiateQontoPayment (ligne 642)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({
        status: "VALIDATED",
        supplierIbanEncrypted: "encrypted",
        amountTTC: null,
        supplierName: "Fournisseur SA",
      }) as never
    );
    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("TTC");
  });

  it("retourne une erreur si supplierName est null dans initiateQontoPayment (ligne 645)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({
        status: "VALIDATED",
        supplierIbanEncrypted: "encrypted",
        amountTTC: 1200,
        supplierName: null,
      }) as never
    );
    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("fournisseur");
  });

  it("retourne une erreur ForbiddenError dans initiateQontoPayment (lignes 721-722)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur generique si la BDD echoue dans initiateQontoPayment (ligne 723)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockRejectedValue(new Error("DB crash"));
    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("Qonto");
  });

});

// ── Branches restantes ────────────────────────────────────────────────────────

describe("uploadSupplierInvoice — branches restantes", () => {
  it("fileSize vaut null quand absent du payload (B1 arm1)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.create.mockResolvedValue(makeInvoice({ fileSize: null }) as never);
    const { fileSize: _, ...noFileSize } = validUploadInput;
    const result = await uploadSupplierInvoice(SOCIETY_ID, noFileSize);
    expect(result.success).toBe(true);
    expect(prismaMock.supplierInvoice.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ fileSize: null }) })
    );
  });
});

describe("updateSupplierInvoiceData — branches restantes", () => {
  it("refuse le retrait sur une facture validée même avec mot de passe", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({ status: "VALIDATED" }) as never);
    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, supplierIban: null, currentPassword: "synthetic" });
    expect(result.success).toBe(false);
    expect(prismaMock.supplierInvoice.updateMany).not.toHaveBeenCalled();
  });

  it("stocke null pour les dates nulles (B18/B20/B22/B24 arm1)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice() as never);
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 1 } as never);
    const result = await updateSupplierInvoiceData(SOCIETY_ID, {
      id: INVOICE_ID,
      invoiceDate: null,
      dueDate: null,
      periodStart: null,
      periodEnd: null,
    });
    expect(result.success).toBe(true);
    expect(prismaMock.supplierInvoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ invoiceDate: null, dueDate: null, periodStart: null, periodEnd: null }),
      })
    );
  });
});

describe("validateSupplierInvoice — branches transaction restantes", () => {
  it("valide sans charge (categoryId null) avec findUnique compteCharge (B36 arm1, B40 arm0, B43/B44/B45/B48/B49/B50 arm1)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({
      status: "PENDING_REVIEW",
      buildingId: "bld-1",
      categoryId: null,
      accountingAccountId: ACCOUNT_ID,
      amountTTC: 1200,
      amountHT: null,
      amountVAT: null,
      description: null,
      invoiceNumber: null,
    }) as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        fiscalYear: prismaMock.fiscalYear,
        accountingAccount: {
          findUnique: vi.fn().mockResolvedValue({ id: "acc-60" }),
          findFirst: vi.fn().mockResolvedValue({ id: "acc-401" }),
        },
        journalEntry: { create: vi.fn().mockResolvedValue({ id: "jnl-1" }) },
        supplierInvoice: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return fn(tx);
    });
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(result.data?.chargeId).toBeNull();
  });

  it("valide avec categoryId et invoiceNumber null dans description charge (B37 arm1)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({
      status: "PENDING_REVIEW",
      buildingId: "bld-1",
      categoryId: "cat-1",
      accountingAccountId: null,
      amountTTC: 1200,
      amountHT: 1000,
      amountVAT: null,
      description: "desc",
      invoiceNumber: null,
    }) as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        fiscalYear: prismaMock.fiscalYear,
        $executeRaw: vi.fn(),
        charge: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: "chg-1" }) },
        accountingAccount: {
          findUnique: vi.fn().mockResolvedValue(null),
          findFirst: vi.fn()
            .mockResolvedValueOnce({ id: "acc-60" })
            .mockResolvedValueOnce({ id: "acc-401" })
            .mockResolvedValueOnce({ id: "acc-44566" }), // TVA déduite : 1 200 − 1 000
        },
        journalEntry: { create: vi.fn().mockResolvedValue({ id: "jnl-1" }) },
        supplierInvoice: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return fn(tx);
    });
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(true);
    expect(result.data?.chargeId).toBe("chg-1");
  });

  it("refuse la validation si les comptes comptables sont introuvables, au lieu d'une facture validée sans écriture (B41 arm1, rattrapage du 17/12/2026)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({
      status: "PENDING_REVIEW",
      buildingId: "bld-1",
      categoryId: null,
      accountingAccountId: ACCOUNT_ID,
      amountTTC: 1200,
    }) as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        fiscalYear: prismaMock.fiscalYear,
        accountingAccount: {
          findUnique: vi.fn().mockResolvedValue(null),
          findFirst: vi.fn().mockResolvedValue(null),
        },
        supplierInvoice: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return fn(tx);
    });
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Compte de charge introuvable/);
  });

  it("A41 — refuse la validation si le compte 44566 est introuvable (jamais débit 1 000 / crédit 1 200)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice({
      status: "PENDING_REVIEW",
      buildingId: "bld-1",
      categoryId: "cat-1",
      accountingAccountId: null,
      amountTTC: 1200,
      amountHT: 1000,
      amountVAT: 200,
      supplierName: "Fournisseur SA",
      invoiceDate: new Date("2026-04-01"),
    }) as never);
    const journalCreate = vi.fn();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        fiscalYear: prismaMock.fiscalYear,
        $executeRaw: vi.fn(),
        charge: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: "chg-vat" }) },
        accountingAccount: {
          findUnique: vi.fn().mockResolvedValue(null),
          findFirst: vi.fn()
            .mockResolvedValueOnce({ id: "acc-60" })
            .mockResolvedValueOnce({ id: "acc-401" })
            .mockResolvedValueOnce(null), // compte 44566 absent
        },
        journalEntry: { create: journalCreate },
        supplierInvoice: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return fn(tx);
    });
    const result = await validateSupplierInvoice(SOCIETY_ID, INVOICE_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Compte de TVA déductible 44566 introuvable/);
    expect(journalCreate).not.toHaveBeenCalled();
  });
});

describe("markSupplierInvoicePaid — branches transaction restantes", () => {
  beforeEach(() => { prismaMock.bankAccount.count.mockResolvedValue(1); });
  it("ne crée pas d'écriture BQUE si comptes 401/512 introuvables (B60 arm1)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({ status: "VALIDATED", amountTTC: 1200, chargeId: null }) as never
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        $queryRaw:vi.fn(),bankTransaction:{findMany:vi.fn().mockResolvedValue([])},
        fiscalYear: prismaMock.fiscalYear,
        accountingAccount: { findFirst: vi.fn().mockResolvedValue(null) },
        supplierInvoice: { findMany: vi.fn().mockResolvedValue([]), update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return fn(tx);
    });
    const result = await markSupplierInvoicePaid(SOCIETY_ID, validPaidInput);
    expect(result.success).toBe(true);
    expect(result.data?.bankJournalEntryId).toBeNull();
  });

  it("gère reference null et supplierName null dans l'écriture BQUE (B62/B63/B64/B65/B66/B67 arm1)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeInvoice({ status: "VALIDATED", amountTTC: 1200, chargeId: null, supplierName: null, reference: "REF-X" }) as never
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (fn: any) => {
      const tx = {
        $queryRaw:vi.fn(),bankTransaction:{findMany:vi.fn().mockResolvedValue([])},
        fiscalYear: prismaMock.fiscalYear,
        accountingAccount: {
          findFirst: vi.fn()
            .mockResolvedValueOnce({ id: "acc-401" })
            .mockResolvedValueOnce({ id: "acc-512" }),
        },
        journalEntry: { create: vi.fn().mockResolvedValue({ id: "bque-x" }) },
        supplierInvoice: { findMany: vi.fn().mockResolvedValue([]), update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      return fn(tx);
    });
    const { reference: _, ...noRef } = validPaidInput;
    const result = await markSupplierInvoicePaid(SOCIETY_ID, noRef);
    expect(result.success).toBe(true);
    expect(result.data?.bankJournalEntryId).toBe("bque-x");
  });
});

describe("initiateQontoPayment — IBAN modifié", () => {
  it("bloque le virement quand l'IBAN diffère de ceux connus et n'est pas confirmé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeValidatedInvoice() as never);
    ibanCheck.assertSupplierIbanCleared.mockResolvedValueOnce("IBAN différent");

    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result).toEqual({ success: false, error: "IBAN différent" });
    expect(prismaMock.bankAccount.findFirst).not.toHaveBeenCalled();
  });
});

describe("initiateQontoPayment — branches restantes", () => {
  it("retourne une erreur si le compte bancaire n'a pas de connexion (B76 arm0)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeValidatedInvoice() as never);
    prismaMock.bankAccount.findFirst.mockResolvedValue(
      makeQontoBankAccount({ connection: null }) as never
    );
    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain("connexion");
  });

  it("initie le virement sans BIC/description/invoiceNumber (B81/B82/B83 arm1)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(
      makeValidatedInvoice({ supplierBic: null, description: null, invoiceNumber: null }) as never
    );
    prismaMock.bankAccount.findFirst.mockResolvedValue(makeQontoBankAccount() as never);
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.supplierInvoice.update.mockResolvedValue(makeValidatedInvoice() as never);
    const result = await initiateQontoPayment(SOCIETY_ID, INVOICE_ID, BANK_ACCOUNT_ID);
    expect(result.success).toBe(true);
    expect(result.data?.qontoTransferId).toBe("qonto-1");
  });
});

describe("updateSupplierInvoiceData — cloisonnement des rattachements (anti-IDOR)", () => {
  const FOREIGN_ID = "clh3x2z4k0009qh8g7z1y2v9z";

  beforeEach(() => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(makeInvoice() as never);
    prismaMock.supplierInvoice.update.mockResolvedValue(makeInvoice() as never);
    prismaMock.supplierInvoice.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.building.count.mockResolvedValue(1 as never);
    prismaMock.lease.count.mockResolvedValue(1 as never);
    prismaMock.tenant.count.mockResolvedValue(1 as never);
    prismaMock.chargeCategory.count.mockResolvedValue(1 as never);
    prismaMock.accountingAccount.count.mockResolvedValue(1 as never);
  });

  it.each([
    ["buildingId", "building", "Immeuble introuvable dans cette société"],
    ["leaseId", "lease", "Bail introuvable dans cette société"],
    ["tenantId", "tenant", "Locataire introuvable dans cette société"],
    ["categoryId", "chargeCategory", "Catégorie de charge introuvable dans cette société"],
    ["accountingAccountId", "accountingAccount", "Compte comptable introuvable dans cette société"],
  ] as const)("refuse un %s d'une autre société", async (field, model, message) => {
    (prismaMock[model].count as unknown as { mockResolvedValue: (v: number) => void }).mockResolvedValue(0);
    const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, [field]: FOREIGN_ID });
    expect(result).toEqual({ success: false, error: message });
    expect(prismaMock.supplierInvoice.update).not.toHaveBeenCalled();
  });

  it.each([undefined, "society-2"])("refuse le rattachement si la société active vaut %s", async (active) => {
    selected = active;
    try {
      const result = await updateSupplierInvoiceData(SOCIETY_ID, { id: INVOICE_ID, buildingId: FOREIGN_ID });
      expect(result).toMatchObject({ success: false, error: expect.stringContaining("Société active") });
      expect(prismaMock.supplierInvoice.updateMany).not.toHaveBeenCalled();
    } finally {
      selected = SOCIETY_ID;
    }
  });

  it("accepte des rattachements de la société", async () => {
    const result = await updateSupplierInvoiceData(SOCIETY_ID, {
      id: INVOICE_ID,
      buildingId: FOREIGN_ID,
      leaseId: FOREIGN_ID,
      tenantId: FOREIGN_ID,
      categoryId: FOREIGN_ID,
      accountingAccountId: FOREIGN_ID,
    });
    expect(result.success).toBe(true);
    expect(prismaMock.accountingAccount.count).toHaveBeenCalledWith({ where: { id: FOREIGN_ID, societyId: SOCIETY_ID } });
  });
});

beforeEach(()=>{prismaMock.supplierInvoice.findMany.mockResolvedValue([]);prismaMock.bankTransaction.findMany.mockResolvedValue([]);});
