import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/management-report-ai", () => ({ analyzeManagementReport: vi.fn() }));
vi.mock("@/lib/society-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/society-storage")>()),
  downloadSocietyStorageFile: vi.fn(),
}));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { analyzeManagementReport } from "@/lib/management-report-ai";
import { downloadSocietyStorageFile } from "@/lib/society-storage";
import {
  getManagementReports,
  getManagementReportById,
  createManualReport,
  deleteManagementReport,
  uploadAndAnalyzeReport,
  confirmManagementReport,
} from "./management-report";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const LEASE_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const REPORT_ID = "clh3x2z4k0002qh8g7z1y2v3v";

const validInput = {
  leaseId: LEASE_ID,
  periodStart: "2025-01-01",
  periodEnd: "2025-01-31",
  grossRent: 1200,
  feeAmountHT: 120,
  feeAmountTTC: 144,
  netTransfer: 1056,
};

function makeReport(overrides = {}) {
  return {
    id: REPORT_ID,
    societyId: SOCIETY_ID,
    leaseId: LEASE_ID,
    periodStart: new Date("2025-01-01"),
    periodEnd: new Date("2025-01-31"),
    grossRent: 1200,
    chargesAmount: null,
    feeAmountHT: 120,
    feeAmountTTC: 144,
    netTransfer: 1056,
    isReconciled: false,
    aiAnalyzed: false,
    notes: null,
    ...overrides,
  };
}

const INVOICE_ID = "clh3x2z4k0003qh8g7z1y2v3w";
const PAYMENT_ID = "clh3x2z4k0004qh8g7z1y2v3x";

function makeLease(overrides = {}) {
  return {
    id: LEASE_ID,
    societyId: SOCIETY_ID,
    isThirdPartyManaged: true,
    tenantId: "clh3x2z4k0010qh8g7z1y2v3t",
    currentRentHT: 1200,
    managementFeeValue: 10,
    managementFeeType: "POURCENTAGE",
    vatRate: 20,
    tenant: { id: "clh3x2z4k0010qh8g7z1y2v3t", firstName: "Jean", lastName: "Dupont", companyName: null },
    lot: {
      id: "clh3x2z4k0020qh8g7z1y2v3t",
      number: "A101",
      building: { id: "clh3x2z4k0030qh8g7z1y2v3t", name: "Résidence Soleil", addressLine1: "1 rue de la Paix", city: "Paris" },
    },
    ...overrides,
  };
}

function makeReportWithLease(overrides = {}) {
  return {
    ...makeReport(),
    reconciledPaymentId: null,
    reconciledAt: null,
    lease: makeLease(),
    ...overrides,
  };
}

const aiResult = {
  periodStart: "2025-01-01",
  periodEnd: "2025-01-31",
  grossRent: 1200,
  chargesAmount: null,
  feeAmountHT: 120,
  feeAmountTTC: 144,
  netTransfer: 1056,
  confidence: 0.9,
};

describe("getManagementReports", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getManagementReports(SOCIETY_ID);
    expect(result.success).toBe(false);
  });

  it("retourne les relevés de gestion de la société", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findMany.mockResolvedValue([makeReport()] as never);

    const result = await getManagementReports(SOCIETY_ID);
    expect(result.success).toBe(true);
    expect((result.data as { reports: unknown[] }).reports).toHaveLength(1);
  });

  it("filtre par leaseId si fourni", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findMany.mockResolvedValue([] as never);

    await getManagementReports(SOCIETY_ID, LEASE_ID);

    expect(prismaMock.managementReport.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ leaseId: LEASE_ID }) })
    );
  });

  it("retourne ForbiddenError si rôle insuffisant (ligne 97)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await getManagementReports(SOCIETY_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne erreur générique si la BDD échoue (lignes 98-99)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findMany.mockRejectedValue(new Error("DB error"));
    const result = await getManagementReports(SOCIETY_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de la recuperation des comptes rendus de gestion" });
  });
});

describe("getManagementReportById", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getManagementReportById(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si relevé introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockResolvedValue(null);

    const result = await getManagementReportById(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne le relevé si trouvé", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockResolvedValue(makeReport() as never);

    const result = await getManagementReportById(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(true);
    expect((result.data as { report: { id: string } }).report.id).toBe(REPORT_ID);
  });

  it("retourne ForbiddenError si rôle insuffisant (ligne 144)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await getManagementReportById(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne erreur générique si la BDD échoue (lignes 145-146)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockRejectedValue(new Error("DB error"));
    const result = await getManagementReportById(SOCIETY_ID, REPORT_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de la recuperation du compte rendu de gestion" });
  });
});

describe("createManualReport", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await createManualReport(SOCIETY_ID, validInput);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si validation Zod échoue", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await createManualReport(SOCIETY_ID, { ...validInput, grossRent: -1 });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si bail introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(null);

    const result = await createManualReport(SOCIETY_ID, validInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si bail non en gestion tiers", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({ isThirdPartyManaged: false }) as never);

    const result = await createManualReport(SOCIETY_ID, validInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/gestion tiers/);
  });

  it("crée le relevé manuellement avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    prismaMock.managementReport.create.mockResolvedValue(makeReport() as never);

    const result = await createManualReport(SOCIETY_ID, validInput);
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe(REPORT_ID);
    expect(prismaMock.managementReport.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ grossRent: 1200, netTransfer: 1056, aiAnalyzed: false }),
      })
    );
  });

  it("retourne ForbiddenError si rôle insuffisant (ligne 486)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await createManualReport(SOCIETY_ID, validInput);
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne erreur générique si la BDD échoue (lignes 487-488)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockRejectedValue(new Error("DB error"));
    const result = await createManualReport(SOCIETY_ID, validInput);
    expect(result).toEqual({ success: false, error: "Erreur lors de la creation du compte rendu de gestion" });
  });
});

describe("deleteManagementReport", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await deleteManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si relevé introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID, { facturation: ["delete"] });
    prismaMock.managementReport.findFirst.mockResolvedValue(null);

    const result = await deleteManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("refuse la suppression si déjà rapproché", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID, { facturation: ["delete"] });
    prismaMock.managementReport.findFirst.mockResolvedValue(makeReport({ isReconciled: true }) as never);

    const result = await deleteManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/déjà rapproché/);
  });

  it("supprime le relevé avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID, { facturation: ["delete"] });
    prismaMock.managementReport.findFirst.mockResolvedValue(makeReport() as never);
    prismaMock.managementReport.deleteMany.mockResolvedValue({ count: 1 } as never);

    const result = await deleteManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(true);
    // Condition « non rapproché » vérifiée à l'écriture (A576).
    expect(prismaMock.managementReport.deleteMany).toHaveBeenCalledWith({
      where: { id: REPORT_ID, societyId: SOCIETY_ID, isReconciled: false },
    });
  });

  it("retourne ForbiddenError si rôle insuffisant (ligne 531)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await deleteManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne erreur générique si la BDD échoue (lignes 532-533)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID, { facturation: ["delete"] });
    prismaMock.managementReport.findFirst.mockRejectedValue(new Error("DB error"));
    const result = await deleteManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de la suppression du compte rendu de gestion" });
  });
});

// ── uploadAndAnalyzeReport ────────────────────────────────────────────────────

describe("uploadAndAnalyzeReport", () => {
  const FILE_URL = "https://cdn.example.com/report.pdf";
  const STORAGE_PATH = `documents/${SOCIETY_ID}/crg/${LEASE_ID}/report.pdf`;

  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, FILE_URL, STORAGE_PATH);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si le bail est introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(null);

    const result = await uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, FILE_URL, STORAGE_PATH);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si le bail n'est pas en gestion tiers", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(makeLease({ isThirdPartyManaged: false }) as never);

    const result = await uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, FILE_URL, STORAGE_PATH);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/gestion tiers/);
  });

  it("retourne une erreur si le téléchargement du fichier échoue", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    vi.mocked(downloadSocietyStorageFile).mockResolvedValue(null);

    const result = await uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, FILE_URL, STORAGE_PATH);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/telecharger/);

  });

  it("analyse le fichier et crée le relevé avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    vi.mocked(downloadSocietyStorageFile).mockResolvedValue({ buffer: Buffer.from("%PDF-1.7"), contentType: null });
    vi.mocked(analyzeManagementReport).mockResolvedValue(aiResult as never);
    prismaMock.managementReport.create.mockResolvedValue(makeReport({ aiAnalyzed: true }) as never);

    const result = await uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, FILE_URL, STORAGE_PATH);
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe(REPORT_ID);
    expect(prismaMock.managementReport.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          aiAnalyzed: true,
          grossRent: 1200,
          reportFileUrl: `/api/storage/view?path=${encodeURIComponent(STORAGE_PATH)}`,
          reportFileStoragePath: STORAGE_PATH,
        }),
      })
    );

  });

  it("retourne ForbiddenError si rôle insuffisant (ligne 248)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, FILE_URL, STORAGE_PATH);
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne erreur générique si la BDD échoue (lignes 249-250)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockRejectedValue(new Error("DB error"));
    const result = await uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, FILE_URL, STORAGE_PATH);
    expect(result).toEqual({ success: false, error: "Erreur lors de l'analyse du compte rendu de gestion" });
  });
});

describe("uploadAndAnalyzeReport — fichiers limités au stockage de la société", () => {
  beforeEach(() => {
    vi.mocked(downloadSocietyStorageFile).mockClear();
  });

  it("refuse un chemin de stockage d'une autre société sans rien télécharger", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const result = await uploadAndAnalyzeReport(
      SOCIETY_ID, LEASE_ID, "https://cdn.example.com/x.pdf", "documents/autre-societe/crg/x.pdf"
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/espace de la societe/);
    expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(prismaMock.managementReport.create).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("refuse une URL arbitraire (SSRF) même sans chemin de stockage", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const result = await uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, "http://169.254.169.254/latest/meta-data", "");
    expect(result.success).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("refuse une traversée de répertoire", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    const result = await uploadAndAnalyzeReport(
      SOCIETY_ID, LEASE_ID, "", `documents/${SOCIETY_ID}/../autre-societe/x.pdf`
    );
    expect(result.success).toBe(false);
    expect(downloadSocietyStorageFile).not.toHaveBeenCalled();
  });
});

// ── confirmManagementReport ───────────────────────────────────────────────────

describe("confirmManagementReport", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await confirmManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si le relevé est introuvable", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockResolvedValue(null);

    const result = await confirmManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si le relevé est déjà rapproché", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockResolvedValue(makeReportWithLease({ isReconciled: true }) as never);

    const result = await confirmManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/déjà rapproché/);
  });

  it("confirme le relevé et crée facture + paiement avec succès", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockResolvedValue(makeReportWithLease() as never);
    prismaMock.$transaction.mockResolvedValue({ invoiceIds: [INVOICE_ID], paymentIds: [PAYMENT_ID], netTransfer: 1056, parts: 1 } as never);

    const result = await confirmManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(true);
    expect(result.data?.invoiceId).toBe(INVOICE_ID);
    expect(result.data?.paymentId).toBe(PAYMENT_ID);
  });

  it("retourne ForbiddenError si rôle insuffisant (ligne 422)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await confirmManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("retourne erreur générique si la BDD échoue (lignes 423-424)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockRejectedValue(new Error("DB error"));
    const result = await confirmManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de la confirmation du compte rendu de gestion" });
  });

  it("exécute le callback transactionnel et vérifie la création de la facture et du paiement", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockResolvedValue(makeReportWithLease() as never);

    // Numérotation : table de compteurs (INSERT … ON CONFLICT … RETURNING)
    prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 6, invoicePrefix: "FAC" }] as never);
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({ id: PAYMENT_ID } as never);
    prismaMock.managementReport.update.mockResolvedValue({} as never);
    prismaMock.managementReport.updateMany.mockResolvedValue({ count: 1 } as never);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));

    const result = await confirmManagementReport(SOCIETY_ID, REPORT_ID);

    expect(result.success).toBe(true);
    expect(result.data?.invoiceId).toBe(INVOICE_ID);
    expect(result.data?.paymentId).toBe(PAYMENT_ID);
    expect(prismaMock.invoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          invoiceType: "APPEL_LOYER",
          status: "PAYE",
          isThirdPartyManaged: true,
          managementFeeHT: 120,
          managementFeeTTC: 144,
          expectedNetAmount: 1056,
        }),
      })
    );
    expect(prismaMock.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ invoiceId: INVOICE_ID, amount: 1056 }),
      })
    );
    // Réservation conditionnelle avant la numérotation (A573), puis référence du règlement.
    expect(prismaMock.managementReport.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: REPORT_ID, societyId: SOCIETY_ID, isReconciled: false },
        data: expect.objectContaining({ isReconciled: true }),
      })
    );
    expect(prismaMock.managementReport.update).toHaveBeenCalledWith({
      where: { id: REPORT_ID },
      data: { reconciledPaymentId: PAYMENT_ID },
    });
  });

  it("inclut une ligne de charges dans la facture si chargesAmount > 0 (lignes 334-337)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockResolvedValue(
      makeReportWithLease({ chargesAmount: 200 }) as never
    );

    // Numérotation : table de compteurs (INSERT … ON CONFLICT … RETURNING)
    prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 11, invoicePrefix: "FAC" }] as never);
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({ id: PAYMENT_ID } as never);
    prismaMock.managementReport.update.mockResolvedValue({} as never);
    prismaMock.managementReport.updateMany.mockResolvedValue({ count: 1 } as never);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));

    const result = await confirmManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(true);

    const invoiceCreateCall = prismaMock.invoice.create.mock.calls[0][0];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const linesCreate = (invoiceCreateCall.data.lines as any).create as any[];
    expect(linesCreate).toHaveLength(2);
    expect(linesCreate[1].label).toContain("Charges");
  });

  it("utilise le fallback vatRate=20 si vatRate est null dans le bail (B29 arm1)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockResolvedValue(
      makeReportWithLease({ lease: makeLease({ vatRate: null }) }) as never
    );
    // Numérotation : table de compteurs (INSERT … ON CONFLICT … RETURNING)
    prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 6, invoicePrefix: "FAC" }] as never);
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({ id: PAYMENT_ID } as never);
    prismaMock.managementReport.update.mockResolvedValue({} as never);
    prismaMock.managementReport.updateMany.mockResolvedValue({ count: 1 } as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));

    const result = await confirmManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(true);
    const invoiceCreateCall = prismaMock.invoice.create.mock.calls[0][0];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((invoiceCreateCall.data.lines as any).create[0].vatRate).toBe(20);
  });

  it("numérote la facture par la suite partagée des factures de la société (table de compteurs)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.managementReport.findFirst.mockResolvedValue(makeReportWithLease() as never);
    prismaMock.$queryRaw.mockResolvedValue([{ lastValue: 1, invoicePrefix: null }] as never);
    prismaMock.invoice.create.mockResolvedValue({ id: INVOICE_ID } as never);
    prismaMock.payment.create.mockResolvedValue({ id: PAYMENT_ID } as never);
    prismaMock.managementReport.update.mockResolvedValue({} as never);
    prismaMock.managementReport.updateMany.mockResolvedValue({ count: 1 } as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));

    const result = await confirmManagementReport(SOCIETY_ID, REPORT_ID);
    expect(result.success).toBe(true);
    // Plus de « lecture puis mise à jour » de la société (non atomique).
    // Deux requêtes brutes : verrou du bail (FOR NO KEY UPDATE) puis attribution du numéro.
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
    expect(prismaMock.society.update).not.toHaveBeenCalled();
    expect(prismaMock.invoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ invoiceNumber: `FAC-${new Date().getFullYear()}-0001` }),
      })
    );
  });
});

// ── Branches manquantes uploadAndAnalyzeReport ────────────────────────────────

describe("uploadAndAnalyzeReport — branches restantes", () => {
  const STORAGE_PATH = `documents/${SOCIETY_ID}/crg/${LEASE_ID}/report.pdf`;

  it("utilise image/jpeg si l'URL ne se termine pas par .pdf (B17 arm1)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const JPG_URL = "https://cdn.example.com/report.jpg";
    prismaMock.lease.findFirst.mockResolvedValue(makeLease() as never);
    vi.mocked(downloadSocietyStorageFile).mockResolvedValue({ buffer: Buffer.from([255,216,255]), contentType: null });
    vi.mocked(analyzeManagementReport).mockResolvedValue({
      ...aiResult,
      periodStart: null,
      periodEnd: null,
      grossRent: null,
      feeAmountHT: null,
      feeAmountTTC: null,
      netTransfer: null,
    } as never);
    prismaMock.managementReport.create.mockResolvedValue(makeReport({ aiAnalyzed: true }) as never);

    const result = await uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, JPG_URL, STORAGE_PATH.replace(".pdf", ".jpg"));
    expect(result.success).toBe(true);
    expect(vi.mocked(analyzeManagementReport)).toHaveBeenCalledWith(
      expect.anything(),
      "image/jpeg",
      expect.anything()
    );
  });

  it("utilise les fallback null pour les champs IA manquants et tenant sans nom (B13-B16, B18-B20, B22-B24)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.lease.findFirst.mockResolvedValue(
      makeLease({
        tenant: { id: "t1", firstName: null, lastName: null, companyName: null },
        managementFeeValue: null,
        managementFeeType: null,
      }) as never
    );
    vi.mocked(downloadSocietyStorageFile).mockResolvedValue({ buffer: Buffer.from("%PDF-1.7"), contentType: null });
    vi.mocked(analyzeManagementReport).mockResolvedValue({
      periodStart: null,
      periodEnd: null,
      grossRent: null,
      chargesAmount: null,
      feeAmountHT: null,
      feeAmountTTC: null,
      netTransfer: null,
      confidence: 0.5,
    } as never);
    prismaMock.managementReport.create.mockResolvedValue(makeReport({ aiAnalyzed: true }) as never);

    const result = await uploadAndAnalyzeReport(SOCIETY_ID, LEASE_ID, "https://cdn.example.com/report.pdf", STORAGE_PATH);
    expect(result.success).toBe(true);
    expect(prismaMock.managementReport.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ grossRent: 0, feeAmountHT: 0, feeAmountTTC: 0, netTransfer: 0 }),
      })
    );
  });
});
