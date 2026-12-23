import { beforeEach, describe, it, expect, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { computeAccountMovementFingerprints } from "@/lib/account-review-fingerprint";
import {
  getFiscalYears,
  createFiscalYear,
  closeFiscalYear,
  getFiscalYearCloseChecklist,
  generateOpeningEntries,
  getAccounts,
  getBalance,
  getGrandLivre,
  createJournalEntry,
  updateJournalEntry,
  deleteJournalEntry,
  validateJournalEntry,
  validateJournalEntries,
  linkJournalEntryDocument,
  bulkImportAccounts,
  bulkImportJournalEntries,
  getFrequentAccountsForJournal,
} from "./accounting";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const FISCAL_YEAR_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const ACCOUNT_ID_1 = "clh3x2z4k0002qh8g7z1y2v3v";
const ACCOUNT_ID_2 = "clh3x2z4k0003qh8g7z1y2v3w";
const ENTRY_ID = "clh3x2z4k0004qh8g7z1y2v3x";
const ENTRY_ID_2 = "clh3x2z4k0005qh8g7z1y2v3y";
const DOCUMENT_ID = "clh3x2z4k0006qh8g7z1y2v3z";

const MOVED_ENTRY = { entryDate: new Date("2025-03-01T10:00:00.000Z"), updatedAt: new Date("2025-03-01T10:00:00.000Z") };

function movedLine(id: string, accountId: string, debit: number, credit: number) {
  return { id, accountId, debit, credit, journalEntry: MOVED_ENTRY };
}

/** Révisions validées dont l'empreinte correspond aux mouvements fournis (A161). */
function validatedReviews(lines: ReturnType<typeof movedLine>[], accountIds: string[]) {
  const fingerprints = computeAccountMovementFingerprints(lines);
  return accountIds.map((accountId) => ({ accountId, reviewedFingerprint: fingerprints.get(accountId) }));
}

function makeFiscalYear(overrides = {}) {
  return {
    id: FISCAL_YEAR_ID,
    societyId: SOCIETY_ID,
    year: 2025,
    startDate: new Date("2025-01-01"),
    endDate: new Date("2025-12-31"),
    isClosed: false,
    closedAt: null,
    closedBy: null,
    ...overrides,
  };
}

const validJournalInput = {
  journalType: "VT",
  entryDate: "2025-01-15",
  label: "Facture loyer",
  lines: [
    { accountId: ACCOUNT_ID_1, debit: 1000, credit: 0 },
    { accountId: ACCOUNT_ID_2, debit: 0, credit: 1000 },
  ],
};

describe("getFiscalYears", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getFiscalYears(SOCIETY_ID);
    expect(result.success).toBe(false);
  });

  it("retourne la liste des exercices fiscaux", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findMany.mockResolvedValue([makeFiscalYear()] as never);

    const result = await getFiscalYears(SOCIETY_ID);
    expect(result.success).toBe(true);
    expect((result.data as unknown[]).length).toBe(1);
  });

  it("retourne une erreur générique si la BDD échoue dans getFiscalYears", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findMany.mockRejectedValue(new Error("DB connection lost"));
    const result = await getFiscalYears(SOCIETY_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de la récupération des exercices" });
  });
});

describe("createFiscalYear", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await createFiscalYear(SOCIETY_ID, { year: 2025, startDate: "2025-01-01", endDate: "2025-12-31" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si validation Zod échoue (année hors plage)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const result = await createFiscalYear(SOCIETY_ID, { year: 1999, startDate: "1999-01-01", endDate: "1999-12-31" });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si l'exercice existe déjà", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findUnique.mockResolvedValue(makeFiscalYear() as never);

    const result = await createFiscalYear(SOCIETY_ID, { year: 2025, startDate: "2025-01-01", endDate: "2025-12-31" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/existe déjà/);
  });

  it("crée l'exercice avec succès", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findUnique.mockResolvedValue(null);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null); // aucun chevauchement
    prismaMock.fiscalYear.create.mockResolvedValue(makeFiscalYear() as never);

    const result = await createFiscalYear(SOCIETY_ID, { year: 2025, startDate: "2025-01-01", endDate: "2025-12-31" });
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe(FISCAL_YEAR_ID);
  });

  it("retourne une erreur si rôle insuffisant pour createFiscalYear", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await createFiscalYear(SOCIETY_ID, { year: 2025, startDate: "2025-01-01", endDate: "2025-12-31" });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans createFiscalYear", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findUnique.mockRejectedValue(new Error("DB connection lost"));
    const result = await createFiscalYear(SOCIETY_ID, { year: 2025, startDate: "2025-01-01", endDate: "2025-12-31" });
    expect(result).toEqual({ success: false, error: "Erreur lors de la création de l'exercice" });
  });
});

describe("closeFiscalYear", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si exercice introuvable", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);

    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si exercice déjà clôturé", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear({ isClosed: true }) as never);
    prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 0 } as never); // rien à réparer
    // Reprise sous verrou (A296) : exercice clos, rien à numéroter ni à figer.
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: true, year: 2025 }] as never);

    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/clôturé/);
  });

  it("retourne une erreur si des écritures en brouillon existent", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.count.mockResolvedValue(3 as never);

    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/brouillon/);
  });

  it("retourne une erreur si la balance n'est pas équilibrée", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.count.mockResolvedValue(0 as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 1000, credit: 500 },
    ] as never);

    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/équilibr/);
  });

  it("retourne une erreur si des comptes mouvementés ne sont pas revus", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.count.mockResolvedValue(0 as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 1000, credit: 1000, accountId: ACCOUNT_ID_1 },
    ] as never);
    prismaMock.accountReview.count
      .mockResolvedValueOnce(0 as never)
      .mockResolvedValueOnce(0 as never);

    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/réviser/);
  });

  it("retourne une erreur si un compte a un point de révision ouvert", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.count.mockResolvedValue(0 as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 1000, credit: 1000, accountId: ACCOUNT_ID_1 },
    ] as never);
    prismaMock.accountReview.count
      .mockResolvedValueOnce(1 as never)
      .mockResolvedValueOnce(1 as never);

    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/point de révision/);
  });

  it("clôture l'exercice avec succès", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.count.mockResolvedValue(0 as never);
    const lines = [movedLine("l1", ACCOUNT_ID_1, 1000, 1000)];
    prismaMock.journalEntryLine.findMany.mockResolvedValue(lines as never);
    prismaMock.accountReview.findMany.mockResolvedValue(validatedReviews(lines, [ACCOUNT_ID_1]) as never);
    prismaMock.accountReview.count.mockResolvedValue(0 as never);
    prismaMock.fiscalYear.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 5 } as never);
    // Verrou de l'exercice pris dans la transaction de clôture.
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false, year: 2025 }] as never);

    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result.success).toBe(true);
    expect(prismaMock.fiscalYear.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isClosed: true }) })
    );
  });

  it("retourne une erreur si rôle insuffisant pour closeFiscalYear", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans closeFiscalYear", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockRejectedValue(new Error("DB connection lost"));
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result).toEqual({
      success: false,
      error: "La clôture a échoué et a été annulée : l'exercice reste ouvert et rien n'a été modifié. Réessayez.",
    });
  });
});

describe("getFiscalYearCloseChecklist", () => {
  it("retourne les contrôles passants quand la clôture est possible", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.count.mockResolvedValue(0);
    const lines = [movedLine("l1", ACCOUNT_ID_1, 100, 0), movedLine("l2", ACCOUNT_ID_2, 0, 100)];
    prismaMock.journalEntryLine.findMany.mockResolvedValue(lines as never);
    prismaMock.accountReview.findMany.mockResolvedValue(validatedReviews(lines, [ACCOUNT_ID_1, ACCOUNT_ID_2]) as never);
    prismaMock.accountReview.count.mockResolvedValue(0);

    const result = await getFiscalYearCloseChecklist(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(true);
    expect(result.data?.canClose).toBe(true);
    expect(result.data?.checks.every((check) => check.status === "PASS")).toBe(true);
  });

  it("retourne les blocages de clôture sans modifier l'exercice", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    // Un brouillon ; aucune écriture hors exercice (A3).
    prismaMock.journalEntry.count.mockImplementation((async ({ where }: { where: { status?: string } }) =>
      (where.status === "BROUILLON" ? 1 : 0)) as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 100, credit: 0, accountId: ACCOUNT_ID_1 },
      { debit: 0, credit: 90, accountId: ACCOUNT_ID_2 },
    ] as never);
    prismaMock.accountReview.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1);

    const result = await getFiscalYearCloseChecklist(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(true);
    expect(result.data?.canClose).toBe(false);
    expect(result.data?.checks.filter((check) => check.status === "BLOCKING")).toHaveLength(3);
    expect(prismaMock.fiscalYear.update).not.toHaveBeenCalled();
  });

  it("bloque la clôture si une dotation est « POSTED » sans écriture (A118)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.count.mockResolvedValue(0);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([] as never);
    prismaMock.journalEntryLine.count.mockResolvedValue(0);
    prismaMock.fixedAssetDepreciationLine.count.mockImplementation(((args: { where: { status: string } }) =>
      Promise.resolve(args.where.status === "POSTED" ? 1 : 0)) as never);

    const result = await getFiscalYearCloseChecklist(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(true);
    expect(result.data?.canClose).toBe(false);
    const depreciation = result.data?.checks.find((check) => check.key === "depreciation");
    expect(depreciation?.status).toBe("BLOCKING");
    expect(depreciation?.detail).toMatch(/sans écriture/);
    expect(prismaMock.fixedAssetDepreciationLine.count).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: "POSTED", journalEntryId: null }) })
    );
  });

  it("retourne une erreur si l'exercice de contrôle est introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);

    const result = await getFiscalYearCloseChecklist(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });
});

describe("generateOpeningEntries", () => {
  it("retourne une erreur si l'exercice source n'est pas clôturé", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear({ isClosed: false }) as never);

    const result = await generateOpeningEntries(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/après clôture/);
  });

  it("génère une écriture d'à-nouveaux équilibrée", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear({ isClosed: true, year: 2025 }) as never);
    prismaMock.fiscalYear.findUnique.mockResolvedValue({
      id: "fy-2026",
      year: 2026,
      startDate: new Date("2026-01-01"),
    } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 1000, credit: 0, accountId: "bank", account: { code: "512000", label: "Banque", type: "5" } },
      { debit: 0, credit: 1000, accountId: "capital", account: { code: "101000", label: "Capital", type: "1" } },
      { debit: 300, credit: 0, accountId: "charge", account: { code: "615100", label: "Entretien", type: "6" } },
      { debit: 0, credit: 300, accountId: "product", account: { code: "706100", label: "Loyers", type: "7" } },
    ] as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "an-entry" } as never);

    const result = await generateOpeningEntries(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result).toEqual({ success: true, data: { id: "an-entry", alreadyExists: false } });
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          journalType: "AN",
          fiscalYearId: "fy-2026",
          reference: `opening:${FISCAL_YEAR_ID}:fy-2026`,
        }),
      })
    );
  });

  it("bloque les à-nouveaux si l'exercice cible est clôturé", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear({ isClosed: true, year: 2025 }) as never);
    prismaMock.fiscalYear.findUnique.mockResolvedValue({
      id: "fy-2026",
      year: 2026,
      startDate: new Date("2026-01-01"),
      isClosed: true,
    } as never);

    const result = await generateOpeningEntries(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/déjà clôturé/);
  });

  it("retourne l'écriture existante si les à-nouveaux existent déjà", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear({ isClosed: true, year: 2025 }) as never);
    prismaMock.fiscalYear.findUnique.mockResolvedValue({
      id: "fy-2026",
      year: 2026,
      startDate: new Date("2026-01-01"),
    } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "existing-an" } as never);

    const result = await generateOpeningEntries(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result).toEqual({ success: true, data: { id: "existing-an", alreadyExists: true } });
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});

describe("getAccounts", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getAccounts(SOCIETY_ID);
    expect(result.success).toBe(false);
  });

  it("retourne la liste des comptes actifs", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000", label: "Clients", type: "4" },
    ] as never);

    const result = await getAccounts(SOCIETY_ID);
    expect(result.success).toBe(true);
    expect((result.data as unknown[]).length).toBe(1);
  });

  it("retourne une erreur générique si la BDD échoue dans getAccounts", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockRejectedValue(new Error("DB connection lost"));
    const result = await getAccounts(SOCIETY_ID);
    expect(result).toEqual({ success: false, error: "Erreur lors de la récupération des comptes" });
  });
});

describe("getFrequentAccountsForJournal", () => {
  it("retourne les comptes les plus utilisés pour un journal canonique ou legacy", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      {
        accountId: ACCOUNT_ID_1,
        account: { id: ACCOUNT_ID_1, code: "411000", label: "Locataires", type: "4" },
        journalEntry: { entryDate: new Date("2026-02-01") },
      },
      {
        accountId: ACCOUNT_ID_1,
        account: { id: ACCOUNT_ID_1, code: "411000", label: "Locataires", type: "4" },
        journalEntry: { entryDate: new Date("2026-01-01") },
      },
      {
        accountId: ACCOUNT_ID_2,
        account: { id: ACCOUNT_ID_2, code: "706100", label: "Loyers", type: "7" },
        journalEntry: { entryDate: new Date("2026-03-01") },
      },
    ] as never);

    const result = await getFrequentAccountsForJournal(SOCIETY_ID, "VENTES");

    expect(result.success).toBe(true);
    expect(result.data).toEqual([
      { id: ACCOUNT_ID_1, code: "411000", label: "Locataires", type: "4", usageCount: 2, lastUsedAt: new Date("2026-02-01") },
      { id: ACCOUNT_ID_2, code: "706100", label: "Loyers", type: "7", usageCount: 1, lastUsedAt: new Date("2026-03-01") },
    ]);
    expect(prismaMock.journalEntryLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          journalEntry: expect.objectContaining({ journalType: { in: ["VT", "VENTES"] } }),
        }),
      })
    );
  });
});

describe("getBalance", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getBalance(SOCIETY_ID, {});
    expect(result.success).toBe(false);
  });

  it("agrège les lignes par compte et calcule les soldes (via SQL)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.$queryRaw.mockResolvedValue([
      { accountId: ACCOUNT_ID_1, code: "411000", label: "Clients", classe: "4", totalDebit: 1500, totalCredit: 0 },
      { accountId: ACCOUNT_ID_2, code: "706000", label: "Produits", classe: "7", totalDebit: 0, totalCredit: 1500 },
    ] as never);

    const result = await getBalance(SOCIETY_ID, {});
    expect(result.success).toBe(true);
    const data = result.data as Array<{ totalDebit: number; totalCredit: number; soldeDebiteur: number; soldeCrediteur: number }>;
    const compte411 = data.find((r: { totalDebit: number }) => r.totalDebit > 0);
    expect(compte411?.totalDebit).toBe(1500);
    expect(compte411?.soldeDebiteur).toBe(1500);
    expect(compte411?.soldeCrediteur).toBe(0);
  });

  it("retourne un tableau vide si aucune ligne", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.$queryRaw.mockResolvedValue([] as never);

    const result = await getBalance(SOCIETY_ID, {});
    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(0);
  });

  it("retourne une erreur générique si la BDD échoue dans getBalance", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.$queryRaw.mockRejectedValue(new Error("DB connection lost"));
    const result = await getBalance(SOCIETY_ID, {});
    expect(result).toEqual({ success: false, error: "Erreur lors du calcul de la balance" });
  });

  it("filtre getBalance par dateTo seul sans dateFrom (branches SQL conditionnelles)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.$queryRaw.mockResolvedValue([] as never);

    const result = await getBalance(SOCIETY_ID, { dateTo: "2025-12-31" });

    expect(result.success).toBe(true);
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
  });

  it("filtre getBalance par classe, fiscalYearId, dateFrom et dateTo (branches SQL conditionnelles)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.$queryRaw.mockResolvedValue([] as never);

    const result = await getBalance(SOCIETY_ID, {
      classe: "4",
      fiscalYearId: FISCAL_YEAR_ID,
      dateFrom: "2025-01-01",
      dateTo: "2025-12-31",
    });

    expect(result.success).toBe(true);
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
  });
});

describe("getGrandLivre", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await getGrandLivre(SOCIETY_ID, {});
    expect(result.success).toBe(false);
  });

  it("calcule le solde cumulé des lignes", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      {
        id: "l1",
        debit: 1000,
        credit: 0,
        label: "Loyer",
        lettrage: null,
        account: { code: "411000", label: "Clients" },
        journalEntry: { entryDate: new Date("2025-01-15"), piece: "FAC-001", journalType: "VT", label: "Facture", status: "VALIDE" },
      },
      {
        id: "l2",
        debit: 0,
        credit: 400,
        label: "Avoir",
        lettrage: null,
        account: { code: "411000", label: "Clients" },
        journalEntry: { entryDate: new Date("2025-01-20"), piece: "AVO-001", journalType: "VT", label: "Avoir", status: "VALIDE" },
      },
    ] as never);
    prismaMock.journalEntryLine.count.mockResolvedValue(2 as never);

    const result = await getGrandLivre(SOCIETY_ID, {});
    expect(result.success).toBe(true);
    const rows = result.data!.data as Array<{ solde: number }>;
    expect(rows[0].solde).toBe(1000);
    expect(rows[1].solde).toBe(600);
    expect(result.data!.total).toBe(2);
    expect(result.data!.page).toBe(1);
    expect(result.data!.pageSize).toBe(100);
  });

  it("réinitialise le solde cumulé pour chaque compte", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      {
        id: "l1",
        accountId: "acc-164100",
        debit: 0,
        credit: 39033.06,
        label: "Solde à nouveau",
        lettrage: null,
        letteringCode: null,
        account: { code: "164100", label: "PRET 82 000 €" },
        journalEntry: { entryDate: new Date("2026-01-01"), piece: "AN-2026-01-01-164100", journalType: "AN", label: "Solde à nouveau", status: "BROUILLON" },
      },
      {
        id: "l2",
        accountId: "acc-164100",
        debit: 459.16,
        credit: 0,
        label: "Emprunts échus - Capital",
        lettrage: null,
        letteringCode: null,
        account: { code: "164100", label: "PRET 82 000 €" },
        journalEntry: { entryDate: new Date("2026-01-20"), piece: "2601-REMP-000001", journalType: "INV", label: "Emprunts échus - Capital", status: "BROUILLON" },
      },
      {
        id: "l3",
        accountId: "acc-164110",
        debit: 0,
        credit: 219834.32,
        label: "Solde à nouveau",
        lettrage: null,
        letteringCode: null,
        account: { code: "164110", label: "PRET 352 580 €" },
        journalEntry: { entryDate: new Date("2026-01-01"), piece: "AN-2026-01-01-164110", journalType: "AN", label: "Solde à nouveau", status: "BROUILLON" },
      },
    ] as never);

    prismaMock.journalEntryLine.count.mockResolvedValue(3 as never);
    const result = await getGrandLivre(SOCIETY_ID, {});

    expect(result.success).toBe(true);
    const rows = result.data!.data as Array<{ accountCode: string; solde: number }>;
    expect(rows.map((row) => ({ accountCode: row.accountCode, solde: row.solde }))).toEqual([
      { accountCode: "164100", solde: -39033.06 },
      { accountCode: "164100", solde: -38573.9 },
      { accountCode: "164110", solde: -219834.32 },
    ]);
  });

  it("filtre par dateTo seul (sans dateFrom)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([]);
    const result = await getGrandLivre(SOCIETY_ID, { dateTo: "2025-12-31" });
    expect(result.success).toBe(true);
    expect(prismaMock.journalEntryLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          journalEntry: expect.objectContaining({
            entryDate: { lt: new Date("2025-12-31T23:00:00.000Z") },
          }),
        }),
      })
    );
  });

  it("filtre par dateTo et dateFrom combinés", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([]);
    const result = await getGrandLivre(SOCIETY_ID, { dateTo: "2025-12-31", dateFrom: "2025-01-01" });
    expect(result.success).toBe(true);
    expect(prismaMock.journalEntryLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          journalEntry: expect.objectContaining({
            entryDate: {
              gte: new Date("2024-12-31T23:00:00.000Z"),
              lt: new Date("2025-12-31T23:00:00.000Z"),
            },
          }),
        }),
      })
    );
  });

  it("filtre les lignes non lettrées sur les champs moderne et legacy", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([]);

    const result = await getGrandLivre(SOCIETY_ID, { nonLettered: true });

    expect(result.success).toBe(true);
    expect(prismaMock.journalEntryLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          letteringCode: null,
          lettrage: null,
        }),
      })
    );
  });

  it("retourne une erreur générique si la BDD échoue dans getGrandLivre", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockRejectedValue(new Error("DB connection lost"));
    const result = await getGrandLivre(SOCIETY_ID, {});
    expect(result).toEqual({ success: false, error: "Erreur lors de la récupération du grand livre" });
  });
});

describe("createJournalEntry", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await createJournalEntry(SOCIETY_ID, validJournalInput);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si validation Zod échoue (moins de 2 lignes)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const result = await createJournalEntry(SOCIETY_ID, {
      ...validJournalInput,
      lines: [{ accountId: ACCOUNT_ID_1, debit: 1000, credit: 0 }],
    });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si le journal comptable n'est pas supporté", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);

    const result = await createJournalEntry(SOCIETY_ID, {
      ...validJournalInput,
      journalType: "BANQUE_LEGACY",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Journal/);
  });

  it("retourne une erreur si débit ≠ crédit", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const result = await createJournalEntry(SOCIETY_ID, {
      ...validJournalInput,
      lines: [
        { accountId: ACCOUNT_ID_1, debit: 1000, credit: 0 },
        { accountId: ACCOUNT_ID_2, debit: 0, credit: 500 },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/équilibr/);
  });

  it("refuse une ligne avec débit et crédit simultanés", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const result = await createJournalEntry(SOCIETY_ID, {
      ...validJournalInput,
      lines: [
        { accountId: ACCOUNT_ID_1, debit: 1000, credit: 1000 },
        { accountId: ACCOUNT_ID_2, debit: 1000, credit: 1000 },
      ],
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/débit ou un crédit/i);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("retourne une erreur si un compte est invalide", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1 },
      // ACCOUNT_ID_2 manquant → compte invalide
    ] as never);

    const result = await createJournalEntry(SOCIETY_ID, validJournalInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/invalide/);
  });

  it("crée l'écriture avec succès", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1 },
      { id: ACCOUNT_ID_2 },
    ] as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: ENTRY_ID } as never);

    const result = await createJournalEntry(SOCIETY_ID, validJournalInput);
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe(ENTRY_ID);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "BROUILLON" }) })
    );
  });

  it("retourne une erreur si rôle insuffisant pour createJournalEntry", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await createJournalEntry(SOCIETY_ID, validJournalInput);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans createJournalEntry", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.accountingAccount.findMany.mockRejectedValue(new Error("DB connection lost"));
    const result = await createJournalEntry(SOCIETY_ID, validJournalInput);
    expect(result).toEqual({ success: false, error: "Erreur lors de la création de l'écriture" });
  });
});

describe("updateJournalEntry", () => {
  it("met à jour une écriture brouillon et remplace ses lignes", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      status: "BROUILLON",
    } as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID,
      isClosed: false,
    } as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1 },
      { id: ACCOUNT_ID_2 },
    ] as never);
    prismaMock.$transaction.mockImplementation(async (callback) => callback(prismaMock) as never);
    prismaMock.journalEntry.update.mockResolvedValue({ id: ENTRY_ID } as never);

    const result = await updateJournalEntry(SOCIETY_ID, ENTRY_ID, {
      ...validJournalInput,
      piece: "OD-001",
      fiscalYearId: FISCAL_YEAR_ID,
    });

    expect(result.success).toBe(true);
    expect(prismaMock.journalEntryLine.deleteMany).toHaveBeenCalledWith({
      where: { journalEntryId: ENTRY_ID },
    });
    expect(prismaMock.journalEntry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ENTRY_ID },
        data: expect.objectContaining({
          journalType: "VT",
          piece: "OD-001",
          lines: expect.objectContaining({ create: expect.any(Array) }),
        }),
      })
    );
  });

  it("refuse de modifier une écriture validée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      status: "VALIDEE",
    } as never);

    const result = await updateJournalEntry(SOCIETY_ID, ENTRY_ID, validJournalInput);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/brouillon/);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("refuse de modifier dans un exercice clôturé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      status: "BROUILLON",
    } as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID,
      isClosed: true,
    } as never);

    const result = await updateJournalEntry(SOCIETY_ID, ENTRY_ID, {
      ...validJournalInput,
      fiscalYearId: FISCAL_YEAR_ID,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/clôturé/);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("refuse de modifier si aucun exercice ne couvre la date", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      status: "BROUILLON",
    } as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);

    const result = await updateJournalEntry(SOCIETY_ID, ENTRY_ID, validJournalInput);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Aucun exercice fiscal ouvert/);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});

/** Brouillon relu sous verrou par lockDraftJournalEntries (relecture R4). */
function mockLockedDraft(id = ENTRY_ID) {
  prismaMock.journalEntry.findMany.mockResolvedValue([
    { id, piece: null, status: "BROUILLON", isValidated: false, fiscalYearId: FISCAL_YEAR_ID, fiscalYear: { isClosed: false } },
  ] as never);
  prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
  prismaMock.journalEntry.deleteMany.mockResolvedValue({ count: 1 } as never);
  prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 1 } as never);
}

describe("deleteJournalEntry", () => {
  it("supprime une écriture brouillon", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID, { comptabilite: ["delete"] });
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      status: "BROUILLON",
    } as never);
    mockLockedDraft();

    const result = await deleteJournalEntry(SOCIETY_ID, ENTRY_ID);

    expect(result.success).toBe(true);
    expect(prismaMock.journalEntry.deleteMany).toHaveBeenCalledWith({
      where: { id: ENTRY_ID, societyId: SOCIETY_ID, status: "BROUILLON" },
    });
  });

  it("refuse de supprimer une écriture validée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID, { comptabilite: ["delete"] });
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      status: "VALIDEE",
    } as never);

    const result = await deleteJournalEntry(SOCIETY_ID, ENTRY_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/brouillon/);
    expect(prismaMock.journalEntry.delete).not.toHaveBeenCalled();
  });

  it("remet à comptabiliser la dotation liée à l'écriture supprimée, dans la même transaction (A118)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID, { comptabilite: ["delete"] });
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: ENTRY_ID, status: "BROUILLON" } as never);
    prismaMock.fixedAssetDepreciationLine.findMany.mockResolvedValue([
      { id: "line-2026", fixedAssetId: "asset-1" },
    ] as never);
    mockLockedDraft();

    const result = await deleteJournalEntry(SOCIETY_ID, ENTRY_ID);

    expect(result.success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.fixedAssetDepreciationLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { journalEntryId: { in: [ENTRY_ID] } } })
    );
    expect(prismaMock.fixedAssetDepreciationLine.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["line-2026"] } },
      data: { status: "PLANNED", journalEntryId: null },
    });
    expect(prismaMock.fixedAsset.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["asset-1"] }, status: "FULLY_DEPRECIATED" },
      data: { status: "ACTIVE" },
    });
    // La dotation est libérée AVANT la suppression (sinon SET NULL efface le lien).
    expect(prismaMock.fixedAssetDepreciationLine.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      prismaMock.journalEntry.deleteMany.mock.invocationCallOrder[0]
    );
  });
});

describe("bulkImportAccounts", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await bulkImportAccounts(SOCIETY_ID, []);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si liste vide", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const result = await bulkImportAccounts(SOCIETY_ID, []);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Aucun/);
  });

  it("importe les comptes et saute les doublons", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findUnique
      .mockResolvedValueOnce(null) // compte 1 nouveau
      .mockResolvedValueOnce({ id: "existing" } as never); // compte 2 existe déjà
    prismaMock.accountingAccount.create.mockResolvedValue({} as never);

    const result = await bulkImportAccounts(SOCIETY_ID, [
      { code: "411000", label: "Clients", type: "4" },
      { code: "706000", label: "Produits", type: "7" },
    ]);
    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(1);
    expect(result.data?.skipped).toBe(1);
  });

  it("retourne une erreur si plus de 500 comptes", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const accounts = Array.from({ length: 501 }, (_, i) => ({ code: `${i}`, label: "Test", type: "4" }));
    const result = await bulkImportAccounts(SOCIETY_ID, accounts);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/500/);
  });

  it("retourne une erreur si rôle insuffisant pour bulkImportAccounts", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await bulkImportAccounts(SOCIETY_ID, [{ code: "411000", label: "Clients", type: "4" }]);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans bulkImportAccounts", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findUnique.mockRejectedValue(new Error("DB connection lost"));
    const result = await bulkImportAccounts(SOCIETY_ID, [{ code: "411000", label: "Clients", type: "4" }]);
    expect(result).toEqual({ success: false, error: "Erreur lors de l'import" });
  });
});

describe("bulkImportJournalEntries", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await bulkImportJournalEntries(SOCIETY_ID, []);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si liste vide", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const result = await bulkImportJournalEntries(SOCIETY_ID, []);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Aucune/);
  });

  it("retourne une erreur si plus de 2000 écritures (ligne 507)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const entries = Array.from({ length: 2001 }, () => ({
      journalType: "VT" as const,
      entryDate: "2025-01-15",
      label: "Test",
      lines: [{ accountCode: "411000", debit: 1000, credit: 0 }],
    }));
    const result = await bulkImportJournalEntries(SOCIETY_ID, entries);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/2000/);
  });

  it("importe les écritures avec succès", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: ENTRY_ID } as never);

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture loyer",
        lines: [
          { accountCode: "411000", debit: 1000, credit: 0 },
          { accountCode: "706000", debit: 0, credit: 1000 },
        ],
      },
    ]);
    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(1);
    expect(result.data?.skipped).toBe(0);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ fiscalYearId: FISCAL_YEAR_ID }),
      })
    );
  });

  it("crée les comptes manquants quand l'import grand-livre l'autorise", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany
      .mockResolvedValueOnce([{ id: ACCOUNT_ID_1, code: "411000" }] as never)
      .mockResolvedValueOnce([
        { id: ACCOUNT_ID_1, code: "411000" },
        { id: ACCOUNT_ID_2, code: "CAJHOLD" },
      ] as never);
    prismaMock.accountingAccount.createMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: ENTRY_ID } as never);

    const result = await bulkImportJournalEntries(
      SOCIETY_ID,
      [
        {
          journalType: "VT",
          entryDate: "2025-01-15",
          label: "Loyer",
          lines: [
            { accountCode: "411000", debit: 1000, credit: 0 },
            { accountCode: "CAJHOLD", accountLabel: "AJ HOLD", debit: 0, credit: 1000 },
          ],
        },
      ],
      { createMissingAccounts: true }
    );

    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(1);
    expect(prismaMock.accountingAccount.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          societyId: SOCIETY_ID,
          code: "CAJHOLD",
          label: "AJ HOLD",
          type: "AUX",
          isActive: true,
        }),
      ],
      skipDuplicates: true,
    });
  });

  it("importe les écritures grand-livre non équilibrées quand la révision est prévue", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "119000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: ENTRY_ID } as never);

    const result = await bulkImportJournalEntries(
      SOCIETY_ID,
      [
        {
          journalType: "AN",
          entryDate: "2025-01-01",
          label: "Solde à nouveau",
          lines: [{ accountCode: "119000", debit: 98422.97, credit: 0 }],
        },
      ],
      { allowUnbalancedEntries: true }
    );

    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(1);
    expect(result.data?.skipped).toBe(0);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "BROUILLON",
          lines: {
            create: [
              expect.objectContaining({
                accountId: ACCOUNT_ID_1,
                debit: 98422.97,
                credit: 0,
              }),
            ],
          },
        }),
      })
    );
  });

  it("saute une écriture importée si son exercice est clôturé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear({ isClosed: true }) as never);

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture loyer",
        lines: [
          { accountCode: "411000", debit: 1000, credit: 0 },
          { accountCode: "706000", debit: 0, credit: 1000 },
        ],
      },
    ]);

    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(0);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.errors[0]).toMatch(/exercice clôturé/);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("saute une écriture importée si aucun exercice ne couvre la date", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture hors exercice",
        lines: [
          { accountCode: "411000", debit: 1000, credit: 0 },
          { accountCode: "706000", debit: 0, credit: 1000 },
        ],
      },
    ]);

    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(0);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.errors[0]).toMatch(/aucun exercice fiscal ouvert/i);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("saute une écriture si le compte est introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([] as never); // aucun compte
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture",
        lines: [{ accountCode: "411000", debit: 1000, credit: 0 }],
      },
    ]);
    expect(result.success).toBe(true);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.errors.length).toBeGreaterThan(0);
  });

  it("saute une écriture importée non équilibrée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture déséquilibrée",
        lines: [
          { accountCode: "411000", debit: 1000, credit: 0 },
          { accountCode: "706000", debit: 0, credit: 900 },
        ],
      },
    ]);

    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(0);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.errors[0]).toContain("non équilibrée");
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("saute une écriture importée avec une ligne débit et crédit simultanés", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture incohérente",
        lines: [
          { accountCode: "411000", debit: 1000, credit: 1000 },
          { accountCode: "706000", debit: 500, credit: 500 },
        ],
      },
    ]);

    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(0);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.errors[0]).toMatch(/débit ou un crédit/i);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("saute une écriture importée avec moins de deux lignes", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "OD",
        entryDate: "2025-01-15",
        label: "Ligne unique",
        lines: [{ accountCode: "411000", debit: 1000, credit: 1000 }],
      },
    ]);

    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(0);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.errors[0]).toContain("Au moins 2 lignes");
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("catch interne avec piece null et throw non-Error — branches ?? et instanceof (ligne 566)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.create.mockRejectedValue("string error");

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture sans pièce",
        lines: [
          { accountCode: "411000", debit: 1000, credit: 0 },
          { accountCode: "706000", debit: 0, credit: 1000 },
        ],
      },
    ]);
    expect(result.success).toBe(true);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.errors[0]).toContain("Erreur");
  });

  it("saute une écriture si la création en BDD échoue (catch interne)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockRejectedValue(new Error("Insert failed"));

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        piece: "FAC-001",
        label: "Facture loyer",
        lines: [
          { accountCode: "411000", debit: 1000, credit: 0 },
          { accountCode: "706000", debit: 0, credit: 1000 },
        ],
      },
    ]);
    expect(result.success).toBe(true);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.errors.length).toBeGreaterThan(0);
  });

  it("retourne une erreur si rôle insuffisant pour bulkImportJournalEntries", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture loyer",
        lines: [{ accountCode: "411000", debit: 1000, credit: 0 }],
      },
    ]);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });

  it("retourne une erreur générique si la BDD échoue dans bulkImportJournalEntries", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockRejectedValue(new Error("DB connection lost"));
    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture loyer",
        lines: [{ accountCode: "411000", debit: 1000, credit: 0 }],
      },
    ]);
    expect(result).toEqual({ success: false, error: "Erreur lors de l'import" });
  });

  it("saute une écriture déjà existante en BDD (doublon)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: ENTRY_ID } as never);

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture loyer",
        lines: [
          { accountCode: "411000", debit: 1000, credit: 0 },
          { accountCode: "706000", debit: 0, credit: 1000 },
        ],
      },
    ]);
    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(0);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.skippedDetails).toEqual([
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        piece: undefined,
        label: "Facture loyer",
        reason: "Écriture déjà présente",
      },
    ]);
  });

  it("refuse un type de journal inconnu", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: ENTRY_ID } as never);

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "MISC",
        entryDate: "2025-01-15",
        label: "Écriture diverse",
        lines: [
          { accountCode: "411000", debit: 500, credit: 0 },
          { accountCode: "706000", debit: 0, credit: 500 },
        ],
      },
    ]);
    expect(result.success).toBe(true);
    expect(result.data?.imported).toBe(0);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.errors[0]).toContain("Journal MISC non supporté");
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});


// ─── ForbiddenError branches ──────────────────────────────────────────────────

describe("getFiscalYears — ForbiddenError", () => {
  it("retourne une erreur si pas de membership (ligne 79)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await getFiscalYears(SOCIETY_ID);
    expect(result.success).toBe(false);
  });
});

describe("getAccounts — ForbiddenError", () => {
  it("retourne une erreur si pas de membership (ligne 203)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await getAccounts(SOCIETY_ID);
    expect(result.success).toBe(false);
  });
});

describe("getBalance — ForbiddenError", () => {
  it("retourne une erreur si pas de membership (ligne 272)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await getBalance(SOCIETY_ID, {});
    expect(result.success).toBe(false);
  });
});

describe("getGrandLivre — ForbiddenError", () => {
  it("retourne une erreur si pas de membership (ligne 332)", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never);
    const result = await getGrandLivre(SOCIETY_ID, {});
    expect(result.success).toBe(false);
  });
});

describe("getGrandLivre — filtres accountId, fiscalYearId, journalType (lignes 289-293)", () => {
  beforeEach(() => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([]);
  });

  it("filtre par accountId", async () => {
    const result = await getGrandLivre(SOCIETY_ID, { accountId: ACCOUNT_ID_1 });
    expect(result.success).toBe(true);
    expect(prismaMock.journalEntryLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ accountId: ACCOUNT_ID_1 }),
      })
    );
  });

  it("filtre par fiscalYearId", async () => {
    const result = await getGrandLivre(SOCIETY_ID, { fiscalYearId: FISCAL_YEAR_ID });
    expect(result.success).toBe(true);
    expect(prismaMock.journalEntryLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          journalEntry: expect.objectContaining({ fiscalYearId: FISCAL_YEAR_ID }),
        }),
      })
    );
  });

  it("filtre par journalType avec ses alias legacy", async () => {
    const result = await getGrandLivre(SOCIETY_ID, { journalType: "VT" });
    expect(result.success).toBe(true);
    expect(prismaMock.journalEntryLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          journalEntry: expect.objectContaining({ journalType: { in: ["VT", "VENTES"] } }),
        }),
      })
    );
  });

  it("filtre les lignes lettrées uniquement sur champs moderne et legacy", async () => {
    const result = await getGrandLivre(SOCIETY_ID, { letteringStatus: "lettered" });

    expect(result.success).toBe(true);
    expect(prismaMock.journalEntryLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ letteringCode: { not: null } }, { lettrage: { not: null } }],
        }),
      })
    );
  });

  it("filtre par code de lettrage sur champs moderne et legacy", async () => {
    const result = await getGrandLivre(SOCIETY_ID, { letteringCode: "AB" });

    expect(result.success).toBe(true);
    expect(prismaMock.journalEntryLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ letteringCode: "AB" }, { lettrage: "AB" }],
        }),
      })
    );
  });

  it("refuse un journalType inconnu", async () => {
    const result = await getGrandLivre(SOCIETY_ID, { journalType: "BANQUE_LEGACY" });
    expect(result).toEqual({ success: false, error: "Journal comptable non supporté" });
    expect(prismaMock.journalEntryLine.findMany).not.toHaveBeenCalled();
  });
});

describe("bulkImportAccounts — code ou label vide", () => {
  it("saute les comptes dont le code ou le label est vide apres trim (ligne 432)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findUnique.mockResolvedValue(null as never);
    prismaMock.accountingAccount.create.mockResolvedValue({} as never);

    const result = await bulkImportAccounts(SOCIETY_ID, [
      { code: "", label: "Clients", type: "4" },
      { code: "411000", label: "", type: "4" },
      { code: "706000", label: "Produits", type: "7" },
    ]);
    expect(result.success).toBe(true);
    expect(result.data?.skipped).toBe(2);
    expect(result.data?.imported).toBe(1);
  });
});

describe("bulkImportJournalEntries — normalizeJournalType branches", () => {
  const makeEntry = (journalType: string) => ({
    journalType,
    entryDate: "2025-01-15",
    label: "Test",
    lines: [
      { accountCode: "411000", debit: 100, credit: 0 },
      { accountCode: "706000", debit: 0, credit: 100 },
    ],
  });

  beforeEach(() => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: ENTRY_ID } as never);
  });

  it("normalise AN (ligne 491)", async () => {
    const r = await bulkImportJournalEntries(SOCIETY_ID, [makeEntry("AN")]);
    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ journalType: "AN" }) })
    );
  });

  it("normalise ACH -> AC (ligne 492)", async () => {
    const r = await bulkImportJournalEntries(SOCIETY_ID, [makeEntry("ACH")]);
    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ journalType: "AC" }) })
    );
  });

  it("normalise BQ -> BQUE (ligne 493)", async () => {
    const r = await bulkImportJournalEntries(SOCIETY_ID, [makeEntry("BQ")]);
    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ journalType: "BQUE" }) })
    );
  });

  it("normalise INV (ligne 494)", async () => {
    const r = await bulkImportJournalEntries(SOCIETY_ID, [makeEntry("INV")]);
    expect(r.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ journalType: "INV" }) })
    );
  });
});

describe("getGrandLivre — line.label null (ligne 318)", () => {
  it("utilise journalEntry.label si line.label est null", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      {
        id: "l1",
        accountId: ACCOUNT_ID_1,
        debit: 500,
        credit: 0,
        label: null,
        lettrage: null,
        account: { code: "411000", label: "Clients" },
        journalEntry: { entryDate: new Date("2025-01-15"), piece: "FAC-001", journalType: "VT", label: "Libellé journal", status: "VALIDE" },
      },
    ] as never);

    prismaMock.journalEntryLine.count.mockResolvedValue(1 as never);
    const result = await getGrandLivre(SOCIETY_ID, {});
    expect(result.success).toBe(true);
    const rows = result.data!.data as Array<{ label: string }>;
    expect(rows[0].label).toBe("Libellé journal");
  });

  it("affiche le code de lettrage moderne si disponible", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      {
        id: "l1",
        accountId: ACCOUNT_ID_1,
        debit: 500,
        credit: 0,
        label: "Loyer",
        lettrage: null,
        letteringCode: "AB",
        account: { code: "411000", label: "Clients" },
        journalEntry: { entryDate: new Date("2025-01-15"), piece: "FAC-001", journalType: "VT", label: "Facture", status: "VALIDEE" },
      },
    ] as never);

    prismaMock.journalEntryLine.count.mockResolvedValue(1 as never);
    const result = await getGrandLivre(SOCIETY_ID, {});

    expect(result.success).toBe(true);
    const rows = result.data!.data as Array<{ lettrage: string | null }>;
    expect(rows[0].lettrage).toBe("AB");
  });

  it("expose l'identifiant du compte pour les actions de traitement depuis le grand livre", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      {
        id: "l1",
        accountId: ACCOUNT_ID_1,
        debit: 500,
        credit: 0,
        label: "Loyer",
        lettrage: null,
        letteringCode: null,
        account: { code: "411000", label: "Clients" },
        journalEntry: { entryDate: new Date("2025-01-15"), piece: "FAC-001", journalType: "VT", label: "Facture", status: "VALIDEE" },
      },
    ] as never);

    prismaMock.journalEntryLine.count.mockResolvedValue(1 as never);
    const result = await getGrandLivre(SOCIETY_ID, {});

    expect(result.success).toBe(true);
    const rows = result.data!.data as Array<{ accountId: string }>;
    expect(rows[0].accountId).toBe(ACCOUNT_ID_1);
  });
});

describe("bulkImportJournalEntries — erreur non-Error dans catch (ligne 566)", () => {
  it("affiche 'Erreur' si l'exception n'est pas une instance de Error", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
      { id: ACCOUNT_ID_2, code: "706000" },
    ] as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(makeFiscalYear() as never);
    prismaMock.journalEntry.create.mockRejectedValue("string-error");

    const result = await bulkImportJournalEntries(SOCIETY_ID, [
      {
        journalType: "VT",
        entryDate: "2025-01-15",
        label: "Facture loyer",
        lines: [
          { accountCode: "411000", debit: 1000, credit: 0 },
          { accountCode: "706000", debit: 0, credit: 1000 },
        ],
      },
    ]);
    expect(result.success).toBe(true);
    expect(result.data?.skipped).toBe(1);
    expect(result.data?.errors[0]).toContain("Erreur");
  });

  it("ne dépasse pas 20 erreurs dans le tableau (lignes 539, 566)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([] as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);

    const entries = Array.from({ length: 25 }, (_, i) => ({
      journalType: "VT",
      entryDate: "2025-01-15",
      label: `Facture ${i}`,
      lines: [{ accountCode: `999${i.toString().padStart(3, "0")}`, debit: 100, credit: 0 }],
    }));

    const result = await bulkImportJournalEntries(SOCIETY_ID, entries);
    expect(result.success).toBe(true);
    expect(result.data?.errors.length).toBeLessThanOrEqual(20);
  });

  it("ne dépasse pas 20 erreurs via journalEntry.create → B64 arm1 L566", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1, code: "411000" },
    ] as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockRejectedValue(new Error("DB create error"));

    // 21 entries with valid account codes → all reach journalEntry.create → all throw
    // First 20 throws: errors.length < 20 → push (arm0 x20)
    // 21st throw: errors.length = 20 >= 20 → skip push (arm1 x1)
    const entries = Array.from({ length: 21 }, (_, i) => ({
      journalType: "VT" as const,
      entryDate: "2025-01-15",
      label: `Facture ${i}`,
      lines: [{ accountCode: "411000", debit: 100, credit: 0 }],
    }));

    const result = await bulkImportJournalEntries(SOCIETY_ID, entries);
    expect(result.success).toBe(true);
    expect(result.data?.errors.length).toBe(20);
    expect(result.data?.skipped).toBe(21);
  });
});

// ─── Tests F-019 : validateJournalEntry + guard exercice clôturé ──────────────

describe("validateJournalEntry", () => {
  it("retourne une erreur si non authentifié", async () => {
    mockUnauthenticated();
    const result = await validateJournalEntry(SOCIETY_ID, ENTRY_ID);
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si l'écriture est introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);

    const result = await validateJournalEntry(SOCIETY_ID, ENTRY_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/introuvable/);
  });

  it("retourne une erreur si l'écriture est déjà validée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      status: "VALIDEE",
    } as never);

    const result = await validateJournalEntry(SOCIETY_ID, ENTRY_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/validée/);
  });

  it("retourne une erreur si l'écriture est clôturée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      status: "CLOTUREE",
    } as never);

    const result = await validateJournalEntry(SOCIETY_ID, ENTRY_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/clôturée/);
  });

  it("valide une écriture en brouillon et la passe à VALIDEE", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      status: "BROUILLON",
      lines: [
        { debit: 100, credit: 0 },
        { debit: 0, credit: 100 },
      ],
    } as never);
    prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 1 } as never);

    const result = await validateJournalEntry(SOCIETY_ID, ENTRY_ID);
    expect(result.success).toBe(true);
    // Passage conditionnel BROUILLON → VALIDEE sous le verrou de l'écriture (A294).
    expect(prismaMock.journalEntry.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "VALIDEE", isValidated: true }),
      })
    );
  });

  it("retourne une erreur si rôle insuffisant", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await validateJournalEntry(SOCIETY_ID, ENTRY_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insuffisantes|refus/i);
  });
});

describe("validateJournalEntries", () => {
  it("valide plusieurs écritures brouillon équilibrées", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findMany.mockResolvedValue([
      {
        id: ENTRY_ID,
        status: "BROUILLON",
        lines: [
          { debit: 1000, credit: 0 },
          { debit: 0, credit: 1000 },
        ],
      },
      {
        id: ENTRY_ID_2,
        status: "BROUILLON",
        lines: [
          { debit: 250, credit: 0 },
          { debit: 0, credit: 250 },
        ],
      },
    ] as never);
    prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 2 } as never);

    const result = await validateJournalEntries(SOCIETY_ID, [ENTRY_ID, ENTRY_ID_2]);

    expect(result.success).toBe(true);
    expect(result.data?.validated).toBe(2);
    expect(prismaMock.journalEntry.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId: SOCIETY_ID, id: { in: [ENTRY_ID, ENTRY_ID_2] }, status: "BROUILLON" },
        data: expect.objectContaining({ status: "VALIDEE", isValidated: true }),
      })
    );
  });

  it("refuse la validation en masse si une écriture n'est pas brouillon", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findMany.mockResolvedValue([
      {
        id: ENTRY_ID,
        status: "VALIDEE",
        lines: [
          { debit: 1000, credit: 0 },
          { debit: 0, credit: 1000 },
        ],
      },
    ] as never);

    const result = await validateJournalEntries(SOCIETY_ID, [ENTRY_ID]);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/brouillon/);
    expect(prismaMock.journalEntry.updateMany).not.toHaveBeenCalled();
  });

  it("refuse la validation en masse si une écriture est déséquilibrée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findMany.mockResolvedValue([
      {
        id: ENTRY_ID,
        status: "BROUILLON",
        lines: [
          { debit: 1000, credit: 0 },
          { debit: 0, credit: 900 },
        ],
      },
    ] as never);

    const result = await validateJournalEntries(SOCIETY_ID, [ENTRY_ID]);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/équilibrée/);
    expect(prismaMock.journalEntry.updateMany).not.toHaveBeenCalled();
  });

  it("refuse la validation en masse si une ligne a débit et crédit simultanés", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findMany.mockResolvedValue([
      {
        id: ENTRY_ID,
        status: "BROUILLON",
        lines: [
          { debit: 1000, credit: 1000 },
          { debit: 500, credit: 500 },
        ],
      },
    ] as never);

    const result = await validateJournalEntries(SOCIETY_ID, [ENTRY_ID]);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/débit et un crédit/i);
    expect(prismaMock.journalEntry.updateMany).not.toHaveBeenCalled();
  });
});

describe("linkJournalEntryDocument", () => {
  it("lie une pièce GED existante à une écriture de la société", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      documentId: null,
    } as never);
    prismaMock.document.findFirst.mockResolvedValue({
      id: DOCUMENT_ID,
      fileName: "facture-edf.pdf",
    } as never);
    mockLockedDraft();

    const result = await linkJournalEntryDocument(SOCIETY_ID, ENTRY_ID, DOCUMENT_ID);

    expect(result.success).toBe(true);
    expect(prismaMock.document.findFirst).toHaveBeenCalledWith({
      where: { id: DOCUMENT_ID, societyId: SOCIETY_ID, deletedAt: null },
      select: { id: true, fileName: true },
    });
    expect(prismaMock.journalEntry.updateMany).toHaveBeenCalledWith({
      where: { id: ENTRY_ID, societyId: SOCIETY_ID, status: "BROUILLON" },
      data: { documentId: DOCUMENT_ID },
    });
  });

  it("détache la pièce GED d'une écriture", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      documentId: DOCUMENT_ID,
    } as never);
    mockLockedDraft();

    const result = await linkJournalEntryDocument(SOCIETY_ID, ENTRY_ID, null);

    expect(result.success).toBe(true);
    expect(prismaMock.document.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.updateMany).toHaveBeenCalledWith({
      where: { id: ENTRY_ID, societyId: SOCIETY_ID, status: "BROUILLON" },
      data: { documentId: null },
    });
  });

  it("refuse une pièce GED introuvable ou hors société", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.findFirst.mockResolvedValue({
      id: ENTRY_ID,
      documentId: null,
    } as never);
    prismaMock.document.findFirst.mockResolvedValue(null);

    const result = await linkJournalEntryDocument(SOCIETY_ID, ENTRY_ID, DOCUMENT_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Document introuvable/);
    expect(prismaMock.journalEntry.update).not.toHaveBeenCalled();
  });
});

describe("createJournalEntry — guard exercice clôturé", () => {
  it("rejette si l'exercice fiscal est clôturé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID,
      isClosed: true,
    } as never);

    const result = await createJournalEntry(SOCIETY_ID, {
      ...validJournalInput,
      fiscalYearId: FISCAL_YEAR_ID,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/clôturé/);
  });

  it("rejette si l'exercice fiscal est introuvable", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);

    const result = await createJournalEntry(SOCIETY_ID, {
      ...validJournalInput,
      fiscalYearId: FISCAL_YEAR_ID,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Exercice fiscal introuvable/);
  });

  it("rejette si la date tombe dans un exercice clôturé même sans fiscalYearId explicite", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID,
      isClosed: true,
    } as never);

    const result = await createJournalEntry(SOCIETY_ID, validJournalInput);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/clôturé/);
  });

  it("rejette si aucun exercice ne couvre la date sans fiscalYearId explicite", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);

    const result = await createJournalEntry(SOCIETY_ID, validJournalInput);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Aucun exercice fiscal ouvert/);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("autorise la création si l'exercice est ouvert", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID,
      year: 2025,
      isClosed: false,
      startDate: new Date("2025-01-01T00:00:00.000Z"),
      endDate: new Date("2025-12-31T00:00:00.000Z"),
    } as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1 },
      { id: ACCOUNT_ID_2 },
    ] as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: ENTRY_ID } as never);

    const result = await createJournalEntry(SOCIETY_ID, {
      ...validJournalInput,
      fiscalYearId: FISCAL_YEAR_ID,
    });

    expect(result.success).toBe(true);
  });

  it("rattache automatiquement l'écriture à l'exercice ouvert couvrant la date", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID,
      isClosed: false,
    } as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_ID_1 },
      { id: ACCOUNT_ID_2 },
    ] as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: ENTRY_ID } as never);

    const result = await createJournalEntry(SOCIETY_ID, validJournalInput);

    expect(result.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ fiscalYearId: FISCAL_YEAR_ID }),
      })
    );
  });
});

