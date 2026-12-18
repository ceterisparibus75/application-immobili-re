import { beforeEach, describe, expect, it, vi } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));

import { createAuditLog } from "@/lib/audit";
import { setAccountCollective } from "./accounting-collective";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const ACCOUNT_ID = "clh3x2z4k0002qh8g7z1y2v3w";

describe("setAccountCollective (décision du 16/12/2026, A390)", () => {
  beforeEach(() => {
    vi.mocked(createAuditLog).mockClear();
    prismaMock.accountingAccount.update.mockImplementation((async ({ data }: { data: Record<string, unknown> }) => ({
      id: ACCOUNT_ID,
      code: "LOC001",
      ...data,
    })) as never);
  });

  it("rattache un compte auxiliaire à son collectif et lui donne sa classe, sans écriture", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findFirst.mockResolvedValue({
      id: ACCOUNT_ID,
      code: "LOC001",
      type: "AUX",
      collectiveAccountCode: null,
    } as never);

    const result = await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, " 411000 ");

    expect(result).toEqual({
      success: true,
      data: { id: ACCOUNT_ID, code: "LOC001", type: "4", collectiveAccountCode: "411000" },
    });
    expect(prismaMock.accountingAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ACCOUNT_ID, societyId: SOCIETY_ID } })
    );
    expect(prismaMock.accountingAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ACCOUNT_ID }, data: { collectiveAccountCode: "411000", type: "4" } })
    );
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.journalEntryLine.updateMany).not.toHaveBeenCalled();
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ entity: "AccountingAccount", entityId: ACCOUNT_ID, action: "UPDATE" })
    );
  });

  it("retire le rattachement (classe AUX)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findFirst.mockResolvedValue({
      id: ACCOUNT_ID,
      code: "LOC001",
      type: "4",
      collectiveAccountCode: "411000",
    } as never);

    const result = await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "");

    expect(result.success).toBe(true);
    expect(prismaMock.accountingAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { collectiveAccountCode: null, type: "AUX" } })
    );
  });

  it("refuse un compte numérique, un collectif invalide ou un compte d'une autre société", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findFirst.mockResolvedValueOnce({
      id: ACCOUNT_ID,
      code: "411000",
      type: "4",
      collectiveAccountCode: null,
    } as never);
    expect((await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "401000")).success).toBe(false);

    // Collectif invalide : refusé avant toute lecture du compte.
    expect(await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "706100")).toMatchObject({
      success: false,
      error: expect.stringContaining("classes 1 à 5"),
    });

    // Classe de bilan autre que 4 : refusée côté serveur comme à l'écran.
    expect(await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "512000")).toMatchObject({
      success: false,
      error: expect.stringContaining("classe 4"),
    });

    prismaMock.accountingAccount.findFirst.mockResolvedValueOnce(null);
    expect(await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "411000")).toEqual({
      success: false,
      error: "Compte introuvable",
    });
    expect(prismaMock.accountingAccount.update).not.toHaveBeenCalled();
  });

  describe("règle « Refuser si exercice clos » (décision du 16/12/2026, relecture A389)", () => {
    const FY_2025 = { id: "fy-2025", year: 2025, startDate: new Date("2025-01-01T00:00:00Z"), endDate: new Date("2025-12-31T23:59:59Z") };
    // Auxiliaire hérité LOC002, de type 6, débité de 1 000,01 € sur 2025 (exercice clos).
    let account: { id: string; code: string; type: string; collectiveAccountCode: string | null };
    const lines2025 = [{ accountId: ACCOUNT_ID, debit: 1000.01, credit: 0 }];
    /** Résultat 2025 tel que la clôture le calcule (classe lue sur la fiche du compte). */
    const result2025 = () =>
      lines2025.reduce((total, line) => {
        if (account.type === "7") return total + line.credit - line.debit;
        if (account.type === "6") return total - (line.debit - line.credit);
        return total;
      }, 0);

    beforeEach(() => {
      account = { id: ACCOUNT_ID, code: "LOC002", type: "6", collectiveAccountCode: null };
      prismaMock.accountingAccount.findFirst.mockImplementation((async () => ({ ...account })) as never);
      prismaMock.accountingAccount.update.mockImplementation((async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(account, data);
        return { ...account };
      }) as never);
      prismaMock.fiscalYear.findMany.mockResolvedValue([FY_2025] as never);
      prismaMock.journalEntryLine.findFirst.mockResolvedValue({
        journalEntry: { entryDate: new Date("2025-06-30T00:00:00Z"), fiscalYearId: "fy-2025" },
      } as never);
    });

    it("LOC002 (type 6, 1 000,01 € au débit sur 2025 clos) : rattachement à 411000 refusé, résultat 2025 inchangé", async () => {
      mockAuthSession("COMPTABLE", SOCIETY_ID);
      const before = result2025();
      expect(before).toBeCloseTo(-1000.01, 2);

      const result = await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "411000");

      expect(result).toEqual({
        success: false,
        error: "Ce compte a des écritures dans un exercice clos (exercice 2025) : passez une écriture de reclassement sur l'exercice ouvert",
      });
      expect(prismaMock.accountingAccount.update).not.toHaveBeenCalled();
      expect(account.type).toBe("6");
      expect(result2025()).toBe(before);
      expect(prismaMock.fiscalYear.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { societyId: SOCIETY_ID, isClosed: true } }));
      const where = prismaMock.journalEntryLine.findFirst.mock.calls[0][0]!.where as { accountId: string; journalEntry: { societyId: string; OR: unknown[] } };
      expect(where.accountId).toBe(ACCOUNT_ID);
      expect(where.journalEntry.societyId).toBe(SOCIETY_ID);
      expect(where.journalEntry.OR).toEqual([
        { fiscalYearId: { in: ["fy-2025"] } },
        { fiscalYearId: null, entryDate: { gte: FY_2025.startDate, lte: FY_2025.endDate } },
      ]);
      expect(createAuditLog).not.toHaveBeenCalled();
    });

    it("même compte sans ligne dans un exercice clos : rattachement accepté", async () => {
      mockAuthSession("COMPTABLE", SOCIETY_ID);
      prismaMock.journalEntryLine.findFirst.mockResolvedValue(null);

      const result = await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "411000");

      expect(result).toMatchObject({ success: true, data: { type: "4", collectiveAccountCode: "411000" } });
    });

    it("changement sans franchir la frontière résultat / bilan (AUX → 4) : aucun contrôle d'exercice clos", async () => {
      mockAuthSession("COMPTABLE", SOCIETY_ID);
      account.type = "AUX";

      const result = await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "401000");

      expect(result).toMatchObject({ success: true, data: { type: "4" } });
      expect(prismaMock.journalEntryLine.findFirst).not.toHaveBeenCalled();
    });

    it("retrait du collectif d'un compte de type 6 avec lignes closes (6 → AUX, hors résultat) : refusé aussi", async () => {
      mockAuthSession("COMPTABLE", SOCIETY_ID);
      account.collectiveAccountCode = null;

      const result = await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, null);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/exercice clos \(exercice 2025\)/);
      expect(account.type).toBe("6");
    });
  });

  it("exige une session", async () => {
    mockUnauthenticated();
    expect((await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "411000")).success).toBe(false);
    expect(prismaMock.accountingAccount.update).not.toHaveBeenCalled();
  });
});

describe("frontière résultat / bilan : définitions du bilan ET de la clôture (relecture A389)", () => {
  const FY_2025 = { id: "fy-2025", year: 2025, startDate: new Date("2025-01-01T00:00:00Z"), endDate: new Date("2025-12-31T23:59:59Z") };
  let account: Record<string, unknown>;

  beforeEach(() => {
    vi.mocked(createAuditLog).mockClear();
    prismaMock.accountingAccount.findFirst.mockImplementation((async () => ({ ...account })) as never);
    prismaMock.accountingAccount.update.mockImplementation((async ({ data }: { data: Record<string, unknown> }) => {
      Object.assign(account, data);
      return { ...account };
    }) as never);
    prismaMock.fiscalYear.findMany.mockResolvedValue([FY_2025] as never);
    prismaMock.journalEntryLine.findFirst.mockResolvedValue({
      journalEntry: { entryDate: new Date("2025-06-30T00:00:00Z"), fiscalYearId: "fy-2025" },
    } as never);
  });

  it("LOC009 (type AUX, nature CHARGE : classe 6 au bilan de gestion) avec lignes en 2025 clos : rattachement à 411000 refusé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    account = { id: ACCOUNT_ID, code: "LOC009", type: "AUX", accountType: "CHARGE", collectiveAccountCode: null };
    const result = await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "411000");
    expect(result.success).toBe(false);
    expect(result.error).toContain("exercice 2025");
    expect(prismaMock.accountingAccount.update).not.toHaveBeenCalled();
  });

  it("type « 61 » de nature ACTIF → 411000 : ni le bilan ni la clôture ne le lisent au résultat, pas de contrôle", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    account = { id: ACCOUNT_ID, code: "LOC010", type: "61", accountType: "ACTIF", collectiveAccountCode: null };
    const result = await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "411000");
    expect(result.success).toBe(true);
    expect(prismaMock.journalEntryLine.findFirst).not.toHaveBeenCalled();
  });

  it("contrôle et mise à jour dans une transaction : exercices FOR SHARE, puis compte FOR UPDATE, puis lecture et écriture", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    account = { id: ACCOUNT_ID, code: "LOC011", type: "AUX", accountType: null, collectiveAccountCode: null };
    expect((await setAccountCollective(SOCIETY_ID, ACCOUNT_ID, "411000")).success).toBe(true);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    const sqls = prismaMock.$queryRaw.mock.calls.map((call) => (call[0] as unknown as string[]).join("?"));
    const fyIndex = sqls.findIndex((sql) => sql.includes('FROM "FiscalYear"') && sql.includes("FOR SHARE") && sql.includes('ORDER BY "id"'));
    const accIndex = sqls.findIndex((sql) => sql.includes('FROM "AccountingAccount"') && sql.includes("FOR UPDATE"));
    expect(fyIndex).toBeGreaterThanOrEqual(0);
    expect(accIndex).toBeGreaterThan(fyIndex);
    const order = prismaMock.$queryRaw.mock.invocationCallOrder;
    expect(order[accIndex]).toBeLessThan(prismaMock.accountingAccount.findFirst.mock.invocationCallOrder[0]);
    expect(prismaMock.accountingAccount.findFirst.mock.invocationCallOrder[0]).toBeLessThan(
      prismaMock.accountingAccount.update.mock.invocationCallOrder[0]
    );
  });
});
