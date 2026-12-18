import { describe, expect, it, vi } from "vitest";

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { AccountType, SensNormal } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));

import { bulkImportAccounts, bulkImportJournalEntries, initDefaultChartOfAccounts } from "./accounting-import";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";

describe("plan comptable par défaut : valeurs des enums (audit A389)", () => {
  it("n'écrit que des valeurs AccountType et SensNormal, ACTIF_NEGATIF pour les 28x", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.count.mockResolvedValue(0);
    prismaMock.accountingAccount.createMany.mockResolvedValue({ count: 1 } as never);

    expect((await initDefaultChartOfAccounts(SOCIETY_ID)).success).toBe(true);

    const data = (prismaMock.accountingAccount.createMany.mock.calls[0][0] as unknown as { data: Array<Record<string, string>> }).data;
    const accountTypes = new Set<string>(Object.values(AccountType));
    const sens = new Set<string>(Object.values(SensNormal));
    for (const account of data) {
      expect(accountTypes.has(account.accountType), `${account.code} ${account.accountType}`).toBe(true);
      expect(sens.has(account.sensNormal), `${account.code} ${account.sensNormal}`).toBe(true);
    }
    expect(data.filter((a) => a.code.startsWith("28")).map((a) => [a.code, a.accountType, a.sensNormal])).toEqual([
      ["281310", "ACTIF_NEGATIF", "CREDIT"],
      ["281320", "ACTIF_NEGATIF", "CREDIT"],
    ]);
    expect(data.find((a) => a.code === "512000")).toMatchObject({ accountType: "ACTIF", sensNormal: "DEBIT" });
    expect(data.find((a) => a.code === "401000")).toMatchObject({ accountType: "PASSIF", sensNormal: "CREDIT" });
    // Classe = premier chiffre du numéro pour chaque compte (décision du 17/12/2026).
    for (const account of data) expect(account.type, account.code).toBe(account.code[0]);
  });
});

describe("import : compte collectif des comptes auxiliaires (décision du 16/12/2026, A390)", () => {
  it("import du grand livre : crée LOC001 rattaché à 411000, classe 4", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany
      .mockResolvedValueOnce([{ id: "a706", code: "706100" }] as never)
      .mockResolvedValueOnce([
        { id: "a706", code: "706100" },
        { id: "aloc", code: "LOC001" },
        { id: "aaj", code: "CAJHOLD" },
      ] as never);
    prismaMock.accountingAccount.createMany.mockResolvedValue({ count: 2 } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "e" } as never);

    const result = await bulkImportJournalEntries(
      SOCIETY_ID,
      [
        {
          journalType: "OD",
          entryDate: "2026-01-02",
          piece: "F001",
          label: "Loyer",
          lines: [
            { accountCode: "LOC001", accountLabel: "Client locataire", debit: 850, credit: 0 },
            { accountCode: "CAJHOLD", accountLabel: "AJ HOLD", debit: 0, credit: 0 },
            { accountCode: "706100", accountLabel: "Loyer", debit: 0, credit: 850 },
          ],
        },
      ],
      { createMissingAccounts: true, collectiveAccounts: { LOC001: "411000", CAJHOLD: "" } }
    );

    expect(result.success).toBe(true);
    expect(prismaMock.accountingAccount.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ code: "LOC001", type: "4", collectiveAccountCode: "411000" }),
        expect.objectContaining({ code: "CAJHOLD", type: "AUX", collectiveAccountCode: null }),
      ],
      skipDuplicates: true,
    });
  });

  it("collectif invalide : refus avant toute création", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);

    const result = await bulkImportJournalEntries(
      SOCIETY_ID,
      [{ journalType: "OD", entryDate: "2026-01-02", label: "x", lines: [{ accountCode: "LOC001", debit: 1, credit: 0 }] }],
      { createMissingAccounts: true, collectiveAccounts: { LOC001: "706100" } }
    );

    expect(result).toMatchObject({ success: false, error: expect.stringContaining("LOC001") });
    expect(prismaMock.accountingAccount.createMany).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("import du plan : auxiliaire rattaché ou AUX (plus « 6 »), enums normalisés", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findUnique.mockResolvedValue(null);
    prismaMock.accountingAccount.create.mockResolvedValue({} as never);

    const result = await bulkImportAccounts(SOCIETY_ID, [
      { code: "LOC001", label: "Dupont", type: "6", collectiveAccountCode: "411000" },
      { code: "FOU-EDF", label: "EDF", type: "6" },
      { code: "512000", label: "Banque", type: "5", accountType: "BILAN_ACTIF", sensNormal: "D" },
      { code: "999000", label: "Divers", type: "9", accountType: "N'IMPORTE", sensNormal: "X" },
    ]);

    expect(result).toMatchObject({ success: true, data: { imported: 4, skipped: 0 } });
    const created = prismaMock.accountingAccount.create.mock.calls.map((call) => (call[0] as { data: Record<string, unknown> }).data);
    expect(created[0]).toMatchObject({ code: "LOC001", type: "4", collectiveAccountCode: "411000" });
    expect(created[1]).toMatchObject({ code: "FOU-EDF", type: "AUX", collectiveAccountCode: null });
    expect(created[2]).toMatchObject({ code: "512000", accountType: "ACTIF", sensNormal: "DEBIT", collectiveAccountCode: null });
    expect(created[3]).toMatchObject({ accountType: null, sensNormal: null });
  });

  it("import du plan : collectif invalide refusé avant toute création", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);

    const result = await bulkImportAccounts(SOCIETY_ID, [{ code: "LOC001", label: "Dupont", type: "AUX", collectiveAccountCode: "LOC" }]);

    expect(result.success).toBe(false);
    expect(prismaMock.accountingAccount.create).not.toHaveBeenCalled();
  });
});

describe("import : collectif limité à la classe 4, comme le plan comptable (relecture A389)", () => {
  it("import du plan : collectif 512000 refusé avant toute création", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const result = await bulkImportAccounts(SOCIETY_ID, [{ code: "LOC001", label: "Dupont", type: "AUX", collectiveAccountCode: "512000" }]);
    expect(result).toMatchObject({ success: false, error: expect.stringContaining("classe 4") });
    expect(prismaMock.accountingAccount.create).not.toHaveBeenCalled();
  });

  it("import du grand livre : collectif 101300 refusé avant toute création", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const result = await bulkImportJournalEntries(
      SOCIETY_ID,
      [{ journalType: "OD", entryDate: "2026-01-02", label: "x", lines: [{ accountCode: "LOC001", debit: 1, credit: 0 }] }],
      { createMissingAccounts: true, collectiveAccounts: { LOC001: "101300" } }
    );
    expect(result).toMatchObject({ success: false, error: expect.stringContaining("classe 4") });
    expect(prismaMock.accountingAccount.createMany).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});
