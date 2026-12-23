import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

const mockComputeLines = vi.hoisted(() =>
  vi.fn().mockReturnValue([
    { label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 },
  ])
);
const mockGetNextInvoiceNumber = vi.hoisted(() => vi.fn().mockResolvedValue("FAC-2025-001"));
const mockGetNextCreditNoteNumber = vi.hoisted(() => vi.fn().mockResolvedValue("AV-2025-001"));
const mockComputePeriodDates = vi.hoisted(() =>
  vi.fn().mockReturnValue({ periodStart: new Date("2025-01-01"), periodEnd: new Date("2025-01-31") })
);
const mockComputeIssueDueDate = vi.hoisted(() =>
  vi.fn().mockReturnValue({ issueDate: new Date("2025-01-01"), dueDate: new Date("2025-01-31") })
);
const mockComputeRentForPeriod = vi.hoisted(() => vi.fn().mockReturnValue(800));
const mockComputeManagementFee = vi.hoisted(() =>
  vi.fn().mockReturnValue({ feeHT: 64, feeVAT: 12.8, feeTTC: 76.8 })
);
const mockBuildRevisionProrataLines = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const mockComputeInvoicePreview = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    leaseId: "lease-1",
    lines: [],
    periodStart: new Date("2025-01-01"),
    periodEnd: new Date("2025-01-31"),
    totalHT: 800,
    totalVAT: 0,
    totalTTC: 800,
  })
);

// buildRentCallLines / rentCallDisplayStart restent réels : ce sont eux qui
// calculent les lignes d'appel (prorata d'occupation, provisions).
vi.mock("./invoice-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./invoice-shared")>()),
  computeLines: mockComputeLines,
  getNextInvoiceNumber: mockGetNextInvoiceNumber,
  getNextCreditNoteNumber: mockGetNextCreditNoteNumber,
  computePeriodDates: mockComputePeriodDates,
  computeIssueDueDate: mockComputeIssueDueDate,
  computeRentForPeriod: mockComputeRentForPeriod,
  computeManagementFee: mockComputeManagementFee,
  buildRevisionProrataLines: mockBuildRevisionProrataLines,
  computeInvoicePreview: mockComputeInvoicePreview,
}));

import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { leaseHoldersForTests, prismaMock } from "@/test/mocks/prisma";
import { Prisma } from "@/generated/prisma/client";
import {
  createInvoice,
  previewInvoiceFromLease,
  previewBatchInvoices,
  generateInvoiceFromLease,
  generateBatchInvoices,
  createCreditNote,
  createCreditNotesBatch,
} from "./invoice-generation";

const SOCIETY_ID = "clh3x2z4k0001qh8g7z1y2v3t";
const TENANT_ID = "clh3x2z4k0002qh8g7z1y2v3t";
const LEASE_ID = "clh3x2z4k0003qh8g7z1y2v3t";
const INVOICE_ID = "clh3x2z4k0004qh8g7z1y2v3t";

// Date d'échéance toujours dans le futur (createInvoice refuse une échéance
// antérieure à la date d'émission = new Date() au moment de l'exécution).
const FUTURE_DUE_DATE = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
  .toISOString()
  .slice(0, 10);

beforeEach(() => {
  mockAuthSession("COMPTABLE", SOCIETY_ID);
  prismaMock.invoice.findMany.mockResolvedValue([] as never);
  prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([] as never);
});

// ── createInvoice ─────────────────────────────────────────────────

describe("createInvoice", () => {
  it("réserve la régularisation au décompte finalisé", async () => {
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID, invoiceType: "REGULARISATION_CHARGES", dueDate: "2035-01-31",
      lines: [{ label: "Charges", quantity: 1, unitPrice: 50, vatRate: 0 }],
    });
    expect(result.error).toContain("Comptes rendus");
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      dueDate: "2025-01-31",
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si le locataire est introuvable", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      dueDate: "2025-01-31",
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("Locataire introuvable");
  });

  it("crée une facture avec succès", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: TENANT_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({
      id: INVOICE_ID,
      invoiceNumber: "FAC-2025-001",
    } as never);

    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      dueDate: FUTURE_DUE_DATE,
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe(INVOICE_ID);
  });

  it("garde-fou : refuse un avoir saisi avec un montant positif", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: TENANT_ID } as never);
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      dueDate: FUTURE_DUE_DATE,
      invoiceType: "AVOIR",
      lines: [{ label: "Geste commercial", quantity: 1, unitPrice: 13.04, vatRate: 0 }],
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/montant négatif/);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("accepte un avoir saisi avec des prix négatifs", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: TENANT_ID } as never);
    mockComputeLines.mockReturnValueOnce([
      { label: "Geste commercial", quantity: 1, unitPrice: -50, vatRate: 0, totalHT: -50, totalVAT: 0, totalTTC: -50 },
    ]);
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      dueDate: FUTURE_DUE_DATE,
      invoiceType: "AVOIR",
      lines: [{ label: "Geste commercial", quantity: 1, unitPrice: -50, vatRate: 0 }],
    });
    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
  });

  it("refuse un bail d'une autre société ou d'un autre locataire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: TENANT_ID } as never);
    prismaMock.lease.findFirst.mockResolvedValue(null);
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      leaseId: LEASE_ID,
      dueDate: FUTURE_DUE_DATE,
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result).toEqual({ success: false, error: "Bail introuvable" });
    expect(prismaMock.lease.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: LEASE_ID, societyId: SOCIETY_ID, tenantId: TENANT_ID } })
    );
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("revalide le chemin du bail si leaseId fourni (ligne 95)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: TENANT_ID } as never);
    prismaMock.lease.findFirst.mockResolvedValue({ id: LEASE_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      leaseId: LEASE_ID,
      dueDate: FUTURE_DUE_DATE,
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result.success).toBe(true);
  });

  it("refuse une date d'échéance antérieure à aujourd'hui", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: TENANT_ID } as never);
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      dueDate: "2020-01-01",
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/antérieure/i);
  });

  it("retourne une erreur si checkSubscriptionActive échoue (ligne 43)", async () => {
    const { checkSubscriptionActive } = await import("@/lib/plan-limits");
    vi.mocked(checkSubscriptionActive).mockResolvedValueOnce({ active: false, message: "Abonnement inactif" } as never);
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      dueDate: "2025-01-31",
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result.success).toBe(false);
    expect(result.error).toBe("Abonnement inactif");
  });

  it("retourne une erreur si rôle insuffisant pour createInvoice (ligne 101)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      dueDate: "2025-01-31",
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans createInvoice (ligne 102)", async () => {
    prismaMock.tenant.findFirst.mockRejectedValue(new Error("DB error"));
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      dueDate: "2025-01-31",
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result).toEqual({ success: false, error: "Erreur lors de la création de la facture" });
  });
});

// ── previewInvoiceFromLease ───────────────────────────────────────

describe("previewInvoiceFromLease", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await previewInvoiceFromLease(SOCIETY_ID, {
      leaseId: LEASE_ID,
      periodMonth: "2025-01",
    });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si le bail est introuvable", async () => {
    mockComputeInvoicePreview.mockResolvedValueOnce(null);
    const result = await previewInvoiceFromLease(SOCIETY_ID, {
      leaseId: LEASE_ID,
      periodMonth: "2025-01",
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("introuvable");
  });

  it("retourne un aperçu avec succès", async () => {
    const result = await previewInvoiceFromLease(SOCIETY_ID, {
      leaseId: LEASE_ID,
      periodMonth: "2025-01",
    });
    expect(result.success).toBe(true);
    expect(result.data?.totalTTC).toBe(800);
  });

  it("retourne une erreur Zod si leaseId invalide (ligne 115)", async () => {
    const result = await previewInvoiceFromLease(SOCIETY_ID, {
      leaseId: "not-a-cuid",
      periodMonth: "2025-01",
    });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si rôle insuffisant pour previewInvoiceFromLease (ligne 123)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await previewInvoiceFromLease(SOCIETY_ID, {
      leaseId: LEASE_ID,
      periodMonth: "2025-01",
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si computeInvoicePreview lève une exception (lignes 124-125)", async () => {
    mockComputeInvoicePreview.mockRejectedValueOnce(new Error("DB error"));
    const result = await previewInvoiceFromLease(SOCIETY_ID, {
      leaseId: LEASE_ID,
      periodMonth: "2025-01",
    });
    expect(result).toEqual({ success: false, error: "Erreur lors de la prévisualisation" });
  });
});

// ── generateInvoiceFromLease ──────────────────────────────────────

describe("generateInvoiceFromLease", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await generateInvoiceFromLease(SOCIETY_ID, {
      leaseId: LEASE_ID,
      periodMonth: "2025-01",
    });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si le bail actif est introuvable", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(null);
    const result = await generateInvoiceFromLease(SOCIETY_ID, {
      leaseId: LEASE_ID,
      periodMonth: "2025-01",
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("introuvable");
  });

  it("retourne une erreur si une facture existe déjà pour la période", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID,
      tenantId: TENANT_ID,
      startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL",
      billingTerm: "ECHU",
      currentRentHT: 800,
      vatApplicable: false,
      vatRate: 0,
      rentFreeMonths: 0,
      progressiveRent: false,
      isThirdPartyManaged: false,
      managementFeeType: null,
      managementFeeValue: null,
      managementFeeBasis: null,
      managementFeeVatRate: 20,
      rentSteps: [],
      chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findMany.mockResolvedValue([{
      id: "existing-inv",
      invoiceNumber: "FAC-2025-001",
      status: "ENVOYEE",
      totalTTC: 800,
      leaseId: LEASE_ID,
      periodStart: new Date("2025-01-01"),
      periodEnd: new Date("2025-01-31"),
      creditNotes: [],
    }] as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, {
      leaseId: LEASE_ID,
      periodMonth: "2025-01",
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("FAC-2025-001");
    expect(result.error).toContain("avoir total");
    // Les appels annulés ne sont jamais chargés comme bloquants.
    const where = (prismaMock.invoice.findMany.mock.calls[0]![0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ societyId: SOCIETY_ID, leaseId: LEASE_ID, invoiceType: "APPEL_LOYER", status: { notIn: ["ANNULEE"] } });
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("génère une facture avec succès", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID,
      tenantId: TENANT_ID,
      startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL",
      billingTerm: "ECHU",
      currentRentHT: 800,
      vatApplicable: false,
      vatRate: 0,
      rentFreeMonths: 0,
      progressiveRent: false,
      isThirdPartyManaged: false,
      managementFeeType: null,
      managementFeeValue: null,
      managementFeeBasis: null,
      managementFeeVatRate: 20,
      rentSteps: [],
      chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({
      id: INVOICE_ID,
      invoiceNumber: "FAC-2025-001",
    } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, {
      leaseId: LEASE_ID,
      periodMonth: "2025-01",
    });
    expect(result.success).toBe(true);
    // Le numéro est alloué à la validation, pas à la création du brouillon
    expect(result.data?.id).toBeDefined();
  });

  it("applique le prorata si bail débuté en cours de mois (lignes 250-255)", async () => {
    // startDate = 15 janvier 2025 : même mois/année que periodStart (2025-01-01) → prorata
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID,
      startDate: new Date("2025-01-15"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false,
      isThirdPartyManaged: false, managementFeeType: null, managementFeeValue: null,
      managementFeeBasis: null, managementFeeVatRate: 20,
      rentSteps: [], chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
  });

  it("applique la franchise partielle si rentFreeMonths décimal (lignes 261-271)", async () => {
    // startDate = 1er décembre 2024, rentFreeMonths = 1.5 → monthsSinceLease = 1 = Math.floor(1.5)
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID,
      startDate: new Date("2024-12-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 1.5, progressiveRent: false,
      isThirdPartyManaged: false, managementFeeType: null, managementFeeValue: null,
      managementFeeBasis: null, managementFeeVatRate: 20,
      rentSteps: [], chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
  });

  it("utilise les lignes de révision prorata si buildRevisionProrataLines non null (lignes 309-310)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID, startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false,
      isThirdPartyManaged: false, managementFeeType: null, managementFeeValue: null,
      managementFeeBasis: null, managementFeeVatRate: 20,
      rentSteps: [], chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    mockBuildRevisionProrataLines.mockResolvedValueOnce({
      lines: [{ label: "Révision loyer", quantity: 1, unitPrice: 50, vatRate: 0, totalHT: 50, totalVAT: 0, totalTTC: 50 }],
      rentHT: 850,
    });
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
  });

  it("inclut les provisions sur charges dans la facture (lignes 325-328)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID, startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false,
      isThirdPartyManaged: false, managementFeeType: null, managementFeeValue: null,
      managementFeeBasis: null, managementFeeVatRate: 20,
      rentSteps: [],
      chargeProvisions: [{ monthlyAmount: 100, vatRate: 20, label: "Provisions charges" }],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
  });

  it("calcule les honoraires de gestion tiers et met à jour la facture (lignes 366-372)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID, startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false,
      isThirdPartyManaged: true, managementFeeType: "POURCENTAGE",
      managementFeeValue: 8, managementFeeBasis: "LOYER_CC", managementFeeVatRate: 20,
      rentSteps: [], chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalled();
  });

  it("calcule chargeProvisions avec fréquence non-mensuelle pour gestion tiers (lignes 367-368)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID, startDate: new Date("2024-01-01"),
      paymentFrequency: "TRIMESTRIEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false,
      isThirdPartyManaged: true, managementFeeType: "POURCENTAGE",
      managementFeeValue: 8, managementFeeBasis: "LOYER_CC", managementFeeVatRate: 20,
      rentSteps: [],
      chargeProvisions: [{ monthlyAmount: 50, vatRate: 20, label: "Charges" }],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalled();
  });

  it("retourne une erreur si rôle insuffisant pour generateInvoiceFromLease (lignes 407-408)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans generateInvoiceFromLease (lignes 409-410)", async () => {
    prismaMock.lease.findFirst.mockRejectedValue(new Error("DB error"));
    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result).toEqual({ success: false, error: "Erreur lors de la génération de la facture" });
  });
});

// ── generateBatchInvoices ─────────────────────────────────────────

describe("generateBatchInvoices", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(false);
  });

  it("retourne 0 créées si aucun bail actif", async () => {
    prismaMock.lease.findMany.mockResolvedValue([]);
    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(0);
    expect(result.data?.skipped).toBe(0);
  });

  it("compte les bails ignorés si une facture existe déjà", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: LEASE_ID,
        tenantId: TENANT_ID,
        startDate: new Date("2024-01-01"),
        paymentFrequency: "MENSUEL",
        billingTerm: "ECHU",
        currentRentHT: 800,
        vatApplicable: false,
        vatRate: 0,
        rentFreeMonths: 0,
        progressiveRent: false,
        rentSteps: [],
        chargeProvisions: [],
        lot: { number: "1", building: { name: "Immeuble A" } },
      },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([{
      leaseId: LEASE_ID,
      periodStart: new Date("2025-01-01"),
      periodEnd: new Date("2025-01-31"),
    }] as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.created).toBe(0);
  });

  it("saute un bail dont l'appel proratisé (début ramené à l'entrée) est déjà émis, compté « déjà émis »", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: LEASE_ID, tenantId: TENANT_ID, startDate: new Date("2025-01-10"), paymentFrequency: "MENSUEL",
        billingTerm: "ECHU", currentRentHT: 800, vatApplicable: false, vatRate: 0, rentFreeMonths: 0,
        progressiveRent: false, rentSteps: [], chargeProvisions: [], lot: { number: "1", building: { name: "Immeuble A" } },
      },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([{
      id: "inv-1", invoiceNumber: "FAC-2025-0001", status: "ENVOYEE", totalTTC: 568, leaseId: LEASE_ID,
      periodStart: new Date("2025-01-10"), periodEnd: new Date("2025-01-31"), creditNotes: [],
    }] as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.data).toMatchObject({ created: 0, skipped: 1, alreadyIssued: 1 });
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("réémet l'appel d'une période dont l'appel est neutralisé par un avoir total", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: LEASE_ID, tenantId: TENANT_ID, startDate: new Date("2024-01-01"), paymentFrequency: "MENSUEL",
        billingTerm: "ECHU", currentRentHT: 800, vatApplicable: false, vatRate: 0, rentFreeMonths: 0,
        progressiveRent: false, rentSteps: [], chargeProvisions: [], lot: { number: "1", building: { name: "Immeuble A" } },
      },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([{
      id: "inv-1", invoiceNumber: "FAC-2025-0001", status: "PAYE", totalTTC: 800, leaseId: LEASE_ID,
      periodStart: new Date("2025-01-01"), periodEnd: new Date("2025-01-31"),
      creditNotes: [{ totalTTC: -800, status: "PAYE", invoiceType: "AVOIR" }],
    }] as never);
    prismaMock.invoice.create.mockResolvedValue({ id: "new" } as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.data).toMatchObject({ created: 1, skipped: 0, alreadyIssued: 0 });
  });

  it("ignore les baux exclus pour la période de génération", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: LEASE_ID,
        tenantId: TENANT_ID,
        startDate: new Date("2024-01-01"),
        paymentFrequency: "MENSUEL",
        billingTerm: "ECHU",
        currentRentHT: 800,
        vatApplicable: false,
        vatRate: 0,
        rentFreeMonths: 0,
        progressiveRent: false,
        rentSteps: [],
        chargeProvisions: [],
        lot: { number: "1", building: { name: "Immeuble A" } },
      },
    ] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([
      {
        leaseId: LEASE_ID,
        periodStart: new Date("2025-01-01"),
        periodEnd: new Date("2025-01-31"),
      },
    ] as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.created).toBe(0);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("crée une facture et déclenche l'audit log si created > 0", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: LEASE_ID,
        tenantId: TENANT_ID,
        startDate: new Date("2024-01-01"),
        paymentFrequency: "MENSUEL",
        billingTerm: "ECHU",
        currentRentHT: 800,
        vatApplicable: false,
        vatRate: 0,
        rentFreeMonths: 0,
        progressiveRent: false,
        rentSteps: [],
        chargeProvisions: [],
        lot: { number: "1", building: { name: "Immeuble A" } },
      },
    ] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(1);
    expect(result.data?.skipped).toBe(0);
    // Verrou du bail puis nouvelle lecture sous ce verrou (A516, décision du 16/12/2026).
    expect(prismaMock.$executeRaw).toHaveBeenCalled();
    // Terme échu : exigible le lendemain de la période (1er février 2025).
    const due = (prismaMock.invoice.create.mock.calls[0]![0] as { data: { dueDate: Date } }).data.dueDate;
    expect([due.getMonth(), due.getDate()]).toEqual([1, 1]);
  });

  it("retourne une erreur si non authentifié pour generateBatchInvoices (UnauthenticatedActionError)", async () => {
    mockUnauthenticated();
    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si rôle insuffisant pour generateBatchInvoices (ForbiddenError ligne 619)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("capture l'erreur par bail si invoice.create échoue (lignes 592-593)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      {
        id: LEASE_ID,
        tenantId: TENANT_ID,
        startDate: new Date("2024-01-01"),
        paymentFrequency: "MENSUEL",
        billingTerm: "ECHU",
        currentRentHT: 800,
        vatApplicable: false,
        vatRate: 0,
        rentFreeMonths: 0,
        progressiveRent: false,
        rentSteps: [],
        chargeProvisions: [],
        lot: { number: "1", building: { name: "Immeuble A" } },
      },
    ] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockRejectedValue(new Error("Transaction failed"));

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(0);
    expect(result.data?.errors).toHaveLength(1);
    expect(result.data?.errors[0]).toContain("Transaction failed");
  });

  it("retourne une erreur générique si la BDD échoue dans generateBatchInvoices", async () => {
    prismaMock.lease.findMany.mockRejectedValue(new Error("DB connection lost"));
    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result).toEqual({ success: false, error: "Erreur lors de la génération en masse" });
  });

  it("retourne une erreur Zod si le format de mois est invalide pour generateBatchInvoices (lignes 426, 428)", async () => {
    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "bad-month" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("AAAA-MM");
  });

  it("utilise les lignes de révision prorata dans generateBatchInvoices (ligne 535)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([{
      id: LEASE_ID, tenantId: TENANT_ID, startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false, rentSteps: [], chargeProvisions: [],
      lot: { number: "1", building: { name: "Immeuble A" } },
    }] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    mockBuildRevisionProrataLines.mockResolvedValueOnce({
      lines: [{ label: "Révision", quantity: 1, unitPrice: 50, vatRate: 0, totalHT: 50, totalVAT: 0, totalTTC: 50 }],
      rentHT: 850,
    });
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(1);
  });

  it("inclut les provisions sur charges dans generateBatchInvoices (lignes 550-553)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([{
      id: LEASE_ID, tenantId: TENANT_ID, startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false, rentSteps: [],
      chargeProvisions: [{ monthlyAmount: 100, vatRate: 20, label: "Charges" }],
      lot: { number: "1", building: { name: "Immeuble A" } },
    }] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(1);
  });

  it("exécute le callback $transaction dans generateBatchInvoices (lignes 569-570)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([{
      id: LEASE_ID, tenantId: TENANT_ID, startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false, rentSteps: [], chargeProvisions: [],
      lot: { number: "1", building: { name: "Immeuble A" } },
    }] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(1);
    expect(prismaMock.invoice.create).toHaveBeenCalled();
  });
});

// ── createCreditNote ──────────────────────────────────────────────

describe("createCreditNote", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await createCreditNote(SOCIETY_ID, {
      originalInvoiceId: INVOICE_ID,
      dueDate: "2025-02-28",
    });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si la facture originale est introuvable", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    const result = await createCreditNote(SOCIETY_ID, {
      originalInvoiceId: INVOICE_ID,
      dueDate: "2025-02-28",
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("introuvable");
  });

  it("retourne une erreur si la facture est déjà un avoir", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue({
      id: INVOICE_ID,
      invoiceType: "AVOIR",
      lines: [],
    } as never);
    const result = await createCreditNote(SOCIETY_ID, {
      originalInvoiceId: INVOICE_ID,
      dueDate: "2025-02-28",
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("avoir sur un avoir");
  });

  it.each([
    ["BROUILLON", "brouillon"],
    ["ANNULEE", "déjà annulée"],
  ])("refuse un avoir sur une facture %s", async (status, message) => {
    prismaMock.invoice.findFirst.mockResolvedValue({
      id: INVOICE_ID,
      invoiceType: "APPEL_LOYER",
      status,
      lines: [],
    } as never);
    const result = await createCreditNote(SOCIETY_ID, {
      originalInvoiceId: INVOICE_ID,
      dueDate: "2025-02-28",
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain(message);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("garde-fou : refuse un avoir sur une facture de montant négatif (l'avoir serait positif)", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue({
      id: INVOICE_ID,
      invoiceType: "REGULARISATION_CHARGES",
      status: "VALIDEE",
      totalTTC: -40,
      lines: [],
    } as never);
    const result = await createCreditNote(SOCIETY_ID, { originalInvoiceId: INVOICE_ID, dueDate: "2025-02-28" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/serait positif/);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur si un avoir existe déjà", async () => {
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({
        id: INVOICE_ID,
        invoiceType: "APPEL_LOYER",
        totalHT: 800,
        totalVAT: 0,
        totalTTC: 800,
        periodStart: null,
        periodEnd: null,
        tenantId: TENANT_ID,
        leaseId: null,
        lines: [],
      } as never)
      .mockResolvedValueOnce({ id: "avoir-id", invoiceNumber: "AV-2025-001" } as never);

    const result = await createCreditNote(SOCIETY_ID, {
      originalInvoiceId: INVOICE_ID,
      dueDate: "2025-02-28",
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("AV-2025-001");
  });

  it("crée un avoir avec succès", async () => {
    prismaMock.invoice.findFirst
      .mockResolvedValueOnce({
        id: INVOICE_ID,
        invoiceType: "APPEL_LOYER",
        invoiceNumber: "FAC-2025-001",
        totalHT: 800,
        totalVAT: 0,
        totalTTC: 800,
        periodStart: null,
        periodEnd: null,
        tenantId: TENANT_ID,
        leaseId: null,
        lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 }],
      } as never)
      .mockResolvedValueOnce(null);

    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({
      id: "avoir-id",
      invoiceNumber: "AV-2025-001",
    } as never);

    const result = await createCreditNote(SOCIETY_ID, {
      originalInvoiceId: INVOICE_ID,
      dueDate: "2025-02-28",
    });
    expect(result.success).toBe(true);
    const data = prismaMock.invoice.create.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data).toMatchObject({ invoiceType: "AVOIR", status: "BROUILLON" });
    expect(data.invoiceNumber).toBeUndefined();
    expect(mockGetNextCreditNoteNumber).not.toHaveBeenCalled();
  });

  it("retourne une erreur si validation Zod échoue (originalInvoiceId invalide)", async () => {
    const result = await createCreditNote(SOCIETY_ID, {
      originalInvoiceId: "not-a-cuid",
      dueDate: "2025-02-28",
    });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si rôle insuffisant pour createCreditNote", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await createCreditNote(SOCIETY_ID, {
      originalInvoiceId: INVOICE_ID,
      dueDate: "2025-02-28",
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans createCreditNote", async () => {
    prismaMock.invoice.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const result = await createCreditNote(SOCIETY_ID, {
      originalInvoiceId: INVOICE_ID,
      dueDate: "2025-02-28",
    });
    expect(result).toEqual({ success: false, error: "Erreur lors de l'émission de l'avoir" });
  });
});

// ── previewBatchInvoices ──────────────────────────────────────────

describe("previewBatchInvoices", () => {
  const validInput = { periodMonth: "2025-01", leaseIds: [LEASE_ID] };

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const r = await previewBatchInvoices(SOCIETY_ID, validInput);
    expect(r.success).toBe(false);
  });

  it("retourne une erreur si le format de mois est invalide", async () => {
    const r = await previewBatchInvoices(SOCIETY_ID, { periodMonth: "2025-13" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("AAAA-MM");
  });

  it("retourne les prévisualisations pour les baux spécifiés", async () => {
    const r = await previewBatchInvoices(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data).toHaveLength(1);
    expect(mockComputeInvoicePreview).toHaveBeenCalledWith(SOCIETY_ID, LEASE_ID, "2025-01");
  });

  it("récupère tous les baux actifs si aucun leaseId spécifié", async () => {
    prismaMock.lease.findMany.mockResolvedValue([
      { id: LEASE_ID },
      { id: "clh3x2z4k0005qh8g7z1y2v3t" },
    ] as never);
    const r = await previewBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(r.success).toBe(true);
    expect(r.data).toHaveLength(2);
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societyId: SOCIETY_ID, status: "EN_COURS" } })
    );
  });

  it("ignore les baux sans prévisualisation (computeInvoicePreview retourne null)", async () => {
    mockComputeInvoicePreview.mockResolvedValueOnce(null);
    const r = await previewBatchInvoices(SOCIETY_ID, validInput);
    expect(r.success).toBe(true);
    expect(r.data).toHaveLength(0);
  });

  it("retourne une erreur si rôle insuffisant pour previewBatchInvoices (ligne 153)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const r = await previewBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans previewBatchInvoices (lignes 154-155)", async () => {
    prismaMock.lease.findMany.mockRejectedValue(new Error("DB error"));
    const r = await previewBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(r).toEqual({ success: false, error: "Erreur lors de la prévisualisation" });
  });
});

// ── Branches manquantes ───────────────────────────────────────────

describe("createInvoice — branches restantes", () => {
  it("retourne une erreur Zod si tenantId invalide (B1 arm0)", async () => {
    const result = await createInvoice(SOCIETY_ID, {
      tenantId: "not-a-cuid",
      dueDate: "2025-01-31",
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result.success).toBe(false);
  });

  it("crée une facture avec periodStart et periodEnd renseignés (B4/B5 arm0)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ id: TENANT_ID } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await createInvoice(SOCIETY_ID, {
      tenantId: TENANT_ID,
      dueDate: FUTURE_DUE_DATE,
      periodStart: "2025-01-01",
      periodEnd: "2025-01-31",
      invoiceType: "APPEL_LOYER",
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0 }],
    });
    expect(result.success).toBe(true);
  });
});

describe("generateInvoiceFromLease — branches restantes", () => {
  it("retourne une erreur Zod si leaseId invalide (B18 arm0)", async () => {
    const result = await generateInvoiceFromLease(SOCIETY_ID, {
      leaseId: "not-a-cuid",
      periodMonth: "2025-01",
    });
    expect(result.success).toBe(false);
  });

  it("traite rentFreeMonths null (B21/B25 arm1)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID,
      startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: null, progressiveRent: false,
      isThirdPartyManaged: false, managementFeeType: null, managementFeeValue: null,
      managementFeeBasis: null, managementFeeVatRate: 20,
      rentSteps: [], chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
  });

  it("n'applique pas la franchise si le mois de la période ne correspond pas (B28 arm1)", async () => {
    // startDate=2024-10-01, rentFreeMonths=1.5 → monthsSinceLease(2025-01)=3, Math.floor(1.5)=1 → 3≠1
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID,
      startDate: new Date("2024-10-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 1.5, progressiveRent: false,
      isThirdPartyManaged: false, managementFeeType: null, managementFeeValue: null,
      managementFeeBasis: null, managementFeeVatRate: 20,
      rentSteps: [], chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
  });

  it("applique la TVA si vatApplicable est true (B29 arm0)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID,
      startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: true, vatRate: 20,
      rentFreeMonths: 0, progressiveRent: false,
      isThirdPartyManaged: false, managementFeeType: null, managementFeeValue: null,
      managementFeeBasis: null, managementFeeVatRate: 20,
      rentSteps: [], chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
  });

  it("utilise 'Lot non précisé' si lot est null (B30 arm1)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID,
      startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false,
      isThirdPartyManaged: false, managementFeeType: null, managementFeeValue: null,
      managementFeeBasis: null, managementFeeVatRate: 20,
      rentSteps: [], chargeProvisions: [],
      lot: null,
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
  });

  it("utilise mult=1 si paymentFrequency inconnu (B31 arm1)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID,
      startDate: new Date("2024-01-01"),
      paymentFrequency: "INCONNU", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false,
      isThirdPartyManaged: false, managementFeeType: null, managementFeeValue: null,
      managementFeeBasis: null, managementFeeVatRate: 20,
      rentSteps: [], chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
  });

  it("utilise mult=1 si paymentFrequency inconnu dans isThirdPartyManaged (B34 arm1)", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID,
      startDate: new Date("2024-01-01"),
      paymentFrequency: "INCONNU", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false,
      isThirdPartyManaged: true, managementFeeType: "POURCENTAGE",
      managementFeeValue: 8, managementFeeBasis: "LOYER_CC", managementFeeVatRate: 20,
      rentSteps: [],
      chargeProvisions: [{ monthlyAmount: 50, vatRate: 20, label: "Charges" }],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).toHaveBeenCalled();
  });

  it("ne met pas à jour la facture si feeTTC = 0 (B35 arm1)", async () => {
    mockComputeManagementFee.mockReturnValueOnce({ feeHT: 0, feeVAT: 0, feeTTC: 0 });
    prismaMock.lease.findFirst.mockResolvedValue({
      id: LEASE_ID, tenantId: TENANT_ID,
      startDate: new Date("2024-01-01"),
      paymentFrequency: "MENSUEL", billingTerm: "ECHU",
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: false,
      isThirdPartyManaged: true, managementFeeType: "POURCENTAGE",
      managementFeeValue: 0, managementFeeBasis: "LOYER_CC", managementFeeVatRate: 20,
      rentSteps: [], chargeProvisions: [],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
    } as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: "FAC-2025-001" } as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });
});

describe("generateBatchInvoices — branches restantes", () => {
  const makeBaseLease = (overrides: Record<string, unknown> = {}) => ({
    id: LEASE_ID, tenantId: TENANT_ID,
    startDate: new Date("2024-01-01"),
    paymentFrequency: "MENSUEL", billingTerm: "ECHU",
    currentRentHT: 800, vatApplicable: false, vatRate: 0,
    rentFreeMonths: 0, progressiveRent: false,
    rentSteps: [], chargeProvisions: [],
    lot: { number: "1", building: { name: "Immeuble A" } },
    ...overrides,
  });

  it("filtre par leaseIds si spécifiés (B39 arm0)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([makeBaseLease()] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01", leaseIds: [LEASE_ID] });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(1);
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: [LEASE_ID] } }) })
    );
  });

  it("traite rentFreeMonths null dans generateBatchInvoices (B41 arm1)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([makeBaseLease({ rentFreeMonths: null })] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(1);
  });

  it("applique la TVA si vatApplicable est true dans generateBatchInvoices (B42 arm0)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([makeBaseLease({ vatApplicable: true, vatRate: 20 })] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(1);
  });

  it("utilise 'Lot non précisé' si lot est null dans generateBatchInvoices (B43 arm1)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([makeBaseLease({ lot: null })] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(1);
  });

  it("utilise mult=1 si paymentFrequency inconnu dans generateBatchInvoices (B44 arm1)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([makeBaseLease({ paymentFrequency: "INCONNU" })] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock)
    );
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.created).toBe(1);
  });

  it("capture 'Erreur inconnue' si l'erreur n'est pas une instance de Error (B46 arm1)", async () => {
    prismaMock.lease.findMany.mockResolvedValue([makeBaseLease()] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockRejectedValue("string-error");

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data?.errors).toHaveLength(1);
    expect(result.data?.errors[0]).toContain("Erreur inconnue");
  });
});

// ── createCreditNotesBatch (avoirs par lot, 10/12/2026) ───────────────

describe("createCreditNotesBatch", () => {
  const ID2 = "clh3x2z4k0009qh8g7z1y2v3t";
  const facture = (o: Record<string, unknown>) => ({
    invoiceType: "APPEL_LOYER", status: "EN_RETARD", totalHT: 800, totalVAT: 0, totalTTC: 800, periodStart: null, periodEnd: null,
    tenantId: TENANT_ID, leaseId: null, creditNotes: [],
    lines: [{ label: "Loyer", quantity: 1, unitPrice: 800, vatRate: 0, totalHT: 800, totalVAT: 0, totalTTC: 800 }], ...o,
  });

  it("refuse une sélection vide", async () => {
    const r = await createCreditNotesBatch(SOCIETY_ID, { invoiceIds: [], dueDate: "2026-12-10" });
    expect(r.success).toBe(false);
  });

  it("crée un avoir par facture éligible et écarte les autres avec leur motif", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      facture({ id: INVOICE_ID, invoiceNumber: "FAC-1" }),
      facture({ id: ID2, invoiceNumber: "FAC-2", creditNotes: [{ invoiceNumber: "AV-9" }] }),
    ] as never);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockResolvedValue({ id: "avoir-1", invoiceNumber: "AV-2025-001" } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));

    const r = await createCreditNotesBatch(SOCIETY_ID, { invoiceIds: [INVOICE_ID, ID2], dueDate: "2026-12-10", reason: "Erreur" });
    expect(r.success).toBe(true);
    expect(r.data?.crees).toEqual([{ id: "avoir-1", pour: "FAC-1" }]);
    expect(r.data?.ecartees).toEqual([{ invoiceNumber: "FAC-2", motif: "Avoir déjà émis (AV-9)" }]);
    const data = prismaMock.invoice.create.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data).toMatchObject({ invoiceType: "AVOIR", status: "BROUILLON", creditNoteForId: INVOICE_ID, totalTTC: -800 });
    // Le brouillon ne consomme aucun numéro d'avoir : il est attribué à la validation (pas de trou).
    expect(data.invoiceNumber).toBeUndefined();
    expect(mockGetNextCreditNoteNumber).not.toHaveBeenCalled();
  });

  it("écarte avoirs, brouillons et factures annulées sans rien créer", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      facture({ id: INVOICE_ID, invoiceNumber: "AV-1", invoiceType: "AVOIR" }),
      facture({ id: ID2, invoiceNumber: null, status: "BROUILLON" }),
    ] as never);
    const r = await createCreditNotesBatch(SOCIETY_ID, { invoiceIds: [INVOICE_ID, ID2], dueDate: "2026-12-10" });
    expect(r.data?.crees).toHaveLength(0);
    expect(r.data?.ecartees.map((e) => e.motif)).toEqual(["C’est déjà un avoir", "Facture en brouillon : à supprimer plutôt qu’à annuler par avoir"]);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });
});

// ─── B6 : la génération proratise loyer ET provisions comme l'aperçu ─────────

describe("génération des appels — prorata d'entrée et de sortie", () => {
  function leaseFor(overrides: Record<string, unknown>) {
    return {
      id: LEASE_ID, tenantId: TENANT_ID,
      startDate: new Date(2020, 0, 1), entryDate: null,
      endDate: new Date(2035, 0, 1), exitDate: null, status: "EN_COURS",
      paymentFrequency: "MENSUEL", billingTerm: "A_ECHOIR",
      billingAnchorMonth: null, billingAnchorDay: null,
      currentRentHT: 800, vatApplicable: false, vatRate: 0,
      rentFreeMonths: 0, progressiveRent: null, rentSteps: [], rentRevisions: [],
      isThirdPartyManaged: false, managementFeeType: null, managementFeeValue: null,
      managementFeeBasis: null, managementFeeVatRate: 20,
      chargeProvisions: [{ monthlyAmount: 100, vatRate: 0, label: "Provision sur charges" }],
      lot: { number: "12", building: { name: "Résidence Les Pins" } },
      ...overrides,
    };
  }

  function createdLines(): Array<{ label: string; totalHT: number }> {
    const call = prismaMock.invoice.create.mock.calls.at(-1)![0] as { data: { lines: { create: Array<{ label: string; totalHT: number }> } } };
    return call.data.lines.create;
  }

  beforeEach(() => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoiceGenerationExclusion.findFirst.mockResolvedValue(null);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);
    prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([] as never);
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID, invoiceNumber: null } as never);
  });

  it("trimestriel 3 000 € entré le 15/02/2026 : T1 = 1 500 € de loyer + 150 € de provisions (et non 0 € + 300 €)", async () => {
    // T1 = 90 j., occupé 45 j. : 3 000 × 45/90 = 1 500 ; 100 × 3 × 45/90 = 150
    mockComputePeriodDates.mockReturnValueOnce({ periodStart: new Date(2026, 0, 1), periodEnd: new Date(2026, 2, 31) });
    prismaMock.lease.findFirst.mockResolvedValue(leaseFor({
      startDate: new Date(2026, 1, 15), paymentFrequency: "TRIMESTRIEL", currentRentHT: 3000,
    }) as never);

    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2026-01" });

    expect(result.success).toBe(true);
    const lines = createdLines();
    expect(lines[0]!.totalHT).toBe(1500);
    expect(lines[0]!.label).toContain("(prorata 45/90 j.)");
    expect(lines[1]!.totalHT).toBe(150);
  });

  it("mensuel entré le 15/03/2025 : 17/31 j. sur loyer et provision", async () => {
    // 800 × 17/31 = 438,71 ; 100 × 17/31 = 54,84
    mockComputePeriodDates.mockReturnValueOnce({ periodStart: new Date(2025, 2, 1), periodEnd: new Date(2025, 2, 31) });
    prismaMock.lease.findFirst.mockResolvedValue(leaseFor({ startDate: new Date(2025, 2, 15) }) as never);

    await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-03" });

    const lines = createdLines();
    expect(lines[0]!.totalHT).toBe(438.71);
    expect(lines[1]!.totalHT).toBe(54.84);
  });

  it("génération en masse : sortie effective le 15/05/2026 sur un trimestre → 45/91 j.", async () => {
    // T2 = 91 j., occupé 01/04–15/05 = 45 j. : 3 000 × 45/91 = 1 483,52 ; 300 × 45/91 = 148,35
    mockComputePeriodDates.mockReturnValueOnce({ periodStart: new Date(2026, 3, 1), periodEnd: new Date(2026, 5, 30) });
    prismaMock.lease.findMany.mockResolvedValue([
      leaseFor({ paymentFrequency: "TRIMESTRIEL", currentRentHT: 3000, exitDate: new Date(2026, 4, 15) }),
    ] as never);

    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2026-04" });

    expect(result.data?.created).toBe(1);
    const lines = createdLines();
    expect(lines[0]!.totalHT).toBe(1483.52);
    expect(lines[1]!.totalHT).toBe(148.35);
  });

  it("génération en masse : la même facture que l'aperçu pour un mois sans prorata", async () => {
    mockComputePeriodDates.mockReturnValueOnce({ periodStart: new Date(2026, 3, 1), periodEnd: new Date(2026, 3, 30) });
    prismaMock.lease.findMany.mockResolvedValue([leaseFor({})] as never);

    await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2026-04" });

    const lines = createdLines();
    expect(lines.map((l) => l.totalHT)).toEqual([800, 100]);
  });
});

// ── Appel de loyer sous verrou du bail (revue R18, M3) ───────────

describe("appel de loyer pendant une fusion de locataires (shareLockLeaseHolder)", () => {
  const OTHER_TENANT = "clh3x2z4k0009qh8g7z1y2v3t";
  const LEASE = {
    id: LEASE_ID,
    tenantId: TENANT_ID,
    startDate: new Date("2024-01-01"),
    paymentFrequency: "MENSUEL",
    billingTerm: "ECHU",
    currentRentHT: 800,
    vatApplicable: false,
    vatRate: 0,
    rentFreeMonths: 0,
    progressiveRent: false,
    isThirdPartyManaged: false,
    managementFeeType: null,
    managementFeeValue: null,
    managementFeeBasis: null,
    managementFeeVatRate: 20,
    rentSteps: [],
    chargeProvisions: [],
    lot: { number: "12", building: { name: "Résidence Les Pins" } },
  };
  const CHANGED = "Le locataire de ce bail a changé pendant la génération (fusion de locataires ou changement de titulaire) : aucun appel n'a été créé pour ce bail. Relancez la génération.";

  /** Requêtes « bail FOR SHARE à condition du titulaire » passées à $queryRaw. */
  function leaseShareLocks(): Prisma.Sql[] {
    return prismaMock.$queryRaw.mock.calls
      .map((call) => {
        const [first, ...values] = call as unknown as [unknown, ...unknown[]];
        return Array.isArray(first) ? Prisma.sql(first as unknown as TemplateStringsArray, ...values) : (first as Prisma.Sql);
      })
      .filter((q) => q.sql.includes('FROM "Lease"') && q.sql.includes("FOR SHARE"));
  }

  beforeEach(() => {
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);
  });

  it("appel unitaire : verrouille le bail avec [bail, titulaire du bail]", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(LEASE as never);
    leaseHoldersForTests.set(LEASE_ID, TENANT_ID);
    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    const locks = leaseShareLocks();
    expect(locks).toHaveLength(1);
    expect(locks[0].values).toEqual([LEASE_ID, TENANT_ID]);
    expect(prismaMock.invoice.create).toHaveBeenCalledOnce();
  });

  it("appel unitaire : titulaire changé pendant la génération (la requête ne renvoie rien) → refus, aucune facture", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(LEASE as never);
    prismaMock.$queryRaw.mockResolvedValueOnce([] as never);
    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result).toEqual({ success: false, error: CHANGED });
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("appel unitaire : bail passé à un autre titulaire (fusion validée) → la base simulée compare et refuse", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(LEASE as never);
    leaseHoldersForTests.set(LEASE_ID, OTHER_TENANT);
    const result = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2025-01" });
    expect(result.error).toBe(CHANGED);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });

  it("génération en masse : valeurs [bail, titulaire du bail] ; titulaire changé → bail compté en erreur, aucune facture", async () => {
    prismaMock.lease.findMany.mockResolvedValue([LEASE] as never);
    leaseHoldersForTests.set(LEASE_ID, OTHER_TENANT);
    const result = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2025-01" });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ created: 0, errors: [`Bail ${LEASE_ID} : ${CHANGED}`] });
    expect(leaseShareLocks().map((q) => q.values)).toEqual([[LEASE_ID, TENANT_ID]]);
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
  });
});
