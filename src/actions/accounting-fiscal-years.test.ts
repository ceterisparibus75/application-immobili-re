/**
 * Clôture, à-nouveaux et bornes des exercices — audit Codex du 17/12/2026
 * (A104, A105, A106, A121). Chaque test reprend le scénario de l'audit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { closeFiscalYear, createFiscalYear, generateOpeningEntries } from "./accounting-fiscal-years";
import { AmbiguousFiscalYearError, findFiscalYearForDate } from "@/lib/accounting-period";
import { linesBalanceInCents } from "@/lib/money-cents";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const FISCAL_YEAR_ID = "clh3x2z4k0001qh8g7z1y2v3u";

/** Transactions sérialisées (comme sous verrou de ligne) avec annulation en cas d'erreur. */
function serializedTransactions(onRollback?: () => void, snapshot?: () => () => void) {
  let chain: Promise<unknown> = Promise.resolve();
  prismaMock.$transaction.mockImplementation(((fn: (tx: typeof prismaMock) => Promise<unknown>) => {
    const run = chain.then(async () => {
      const restore = snapshot?.();
      try {
        return await fn(prismaMock);
      } catch (error) {
        restore?.();
        onRollback?.();
        throw error;
      }
    });
    chain = run.catch(() => undefined);
    return run;
  }) as never);
}

describe("closeFiscalYear — A104 : clôture et verrouillage des écritures en une transaction", () => {
  let state: { isClosed: boolean; entries: Array<{ status: string }> };
  let failEntriesUpdate: boolean;

  beforeEach(() => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    state = { isClosed: false, entries: [{ status: "VALIDEE" }, { status: "VALIDEE" }] };
    failEntriesUpdate = false;
    serializedTransactions(undefined, () => {
      const copy = { isClosed: state.isClosed, entries: state.entries.map((e) => ({ ...e })) };
      return () => { state = copy; };
    });
    prismaMock.fiscalYear.findFirst.mockImplementation((async () => ({
      id: FISCAL_YEAR_ID, year: 2025, isClosed: state.isClosed,
      startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31"),
    })) as never);
    prismaMock.journalEntry.count.mockResolvedValue(0);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([]);
    prismaMock.journalEntryLine.count.mockResolvedValue(0);
    prismaMock.fixedAssetDepreciationLine.count.mockResolvedValue(0);
    // Verrou de l'exercice (FOR UPDATE) lu dans la transaction de clôture.
    prismaMock.$queryRaw.mockImplementation((async () => [{ isClosed: state.isClosed, year: 2025 }]) as never);
    // Ancien chemin (hors transaction) : écrit directement.
    prismaMock.fiscalYear.update.mockImplementation((async () => { state.isClosed = true; return {}; }) as never);
    prismaMock.fiscalYear.updateMany.mockImplementation((async ({ where }: { where: { isClosed?: boolean } }) => {
      if (where.isClosed === false && state.isClosed) return { count: 0 };
      state.isClosed = true;
      return { count: 1 };
    }) as never);
    prismaMock.journalEntry.updateMany.mockImplementation((async ({ where }: { where: { status?: { not: string } } }) => {
      if (failEntriesUpdate) {
        failEntriesUpdate = false;
        return Promise.reject(new Error("connexion perdue"));
      }
      let count = 0;
      for (const entry of state.entries) {
        if (where.status?.not && entry.status === where.status.not) continue;
        entry.status = "CLOTUREE";
        count++;
      }
      return { count };
    }) as never);
  });

  it("une panne entre les deux étapes n'est pas définitive : le nouvel essai clôture et verrouille", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    failEntriesUpdate = true;
    const first = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(first.success).toBe(false);
    // Annulée en bloc : l'exercice n'est pas resté clôturé sans ses écritures.
    expect(state.isClosed).toBe(false);

    const retry = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(retry).toEqual({ success: true });
    expect(state.isClosed).toBe(true);
    expect(state.entries.every((e) => e.status === "CLOTUREE")).toBe(true);
  });

  it("répare un exercice déjà clôturé dont des écritures ne sont pas verrouillées", async () => {
    state.isClosed = true; // laissé par une clôture interrompue (ancien code)
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result).toEqual({ success: true });
    expect(state.entries.every((e) => e.status === "CLOTUREE")).toBe(true);
  });

  it("refuse toujours un exercice clôturé dont toutes les écritures sont verrouillées", async () => {
    state = { isClosed: true, entries: [{ status: "CLOTUREE" }] };
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result).toEqual({ success: false, error: "Cet exercice est déjà clôturé" });
  });
});

describe("generateOpeningEntries — A105 : générations simultanées", () => {
  it("deux générations simultanées ne créent qu'une écriture d'à-nouveaux", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    serializedTransactions();
    const created: Array<{ id: string; reference: string }> = [];
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID, year: 2025, isClosed: true,
      startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31"),
    } as never);
    prismaMock.fiscalYear.findUnique.mockResolvedValue({
      id: "fy-2026", year: 2026, startDate: new Date("2026-01-01"), isClosed: false,
    } as never);
    prismaMock.journalEntry.findFirst.mockImplementation((async ({ where }: { where: { reference: string } }) =>
      created.find((entry) => entry.reference === where.reference) ?? null) as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 1000, credit: 0, accountId: "bank", account: { code: "512000", label: "Banque", type: "5" } },
      { debit: 0, credit: 1000, accountId: "capital", account: { code: "101000", label: "Capital", type: "1" } },
    ] as never);
    prismaMock.journalEntry.create.mockImplementation((async ({ data }: { data: { reference: string } }) => {
      const entry = { id: `an-${created.length + 1}`, reference: data.reference };
      created.push(entry);
      return { id: entry.id };
    }) as never);

    const [a, b] = await Promise.all([
      generateOpeningEntries(SOCIETY_ID, FISCAL_YEAR_ID),
      generateOpeningEntries(SOCIETY_ID, FISCAL_YEAR_ID),
    ]);

    expect(created).toHaveLength(1);
    expect([a.data?.alreadyExists, b.data?.alreadyExists].sort()).toEqual([false, true]);
    expect(a.data?.id).toBe("an-1");
    expect(b.data?.id).toBe("an-1");
    // Verrou de ligne pris sur l'exercice cible avant le contrôle d'existence.
    // Ordre des verrous (relecture A560) : société FOR KEY SHARE, exercice
    // source FOR SHARE, exercice cible FOR UPDATE, avant le contrôle d'existence.
    const lockSqls = prismaMock.$queryRaw.mock.calls.slice(0, 3).map((call) => (call[0] as unknown as string[]).join("?"));
    expect(lockSqls[0]).toMatch(/FROM "Society" WHERE "id" = \? FOR KEY SHARE/);
    expect(lockSqls[1]).toMatch(/FROM "FiscalYear" WHERE "id" = \? FOR SHARE/);
    expect(lockSqls[2]).toMatch(/FROM "FiscalYear" WHERE "id" = \? FOR UPDATE/);
  });
});

describe("A106 — équilibre en centimes entiers, sans tolérance", () => {
  beforeEach(() => mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID));

  it("la clôture refuse une balance de 10,00 € au débit pour 10,01 € au crédit", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID, year: 2025, isClosed: false,
      startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31"),
    } as never);
    prismaMock.journalEntry.count.mockResolvedValue(0);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 10, credit: 0, accountId: "a" },
      { debit: 0, credit: 10.01, accountId: "b" },
    ] as never);
    prismaMock.accountReview.count.mockResolvedValueOnce(2).mockResolvedValueOnce(0);
    prismaMock.journalEntryLine.count.mockResolvedValue(0);
    prismaMock.fixedAssetDepreciationLine.count.mockResolvedValue(0);

    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/pas équilibrée/);
    expect(prismaMock.fiscalYear.updateMany).not.toHaveBeenCalled();
  });

  it("les à-nouveaux reportent un solde de 0,01 € et restent équilibrés au centime", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID, year: 2025, isClosed: true,
      startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31"),
    } as never);
    prismaMock.fiscalYear.findUnique.mockResolvedValue({
      id: "fy-2026", year: 2026, startDate: new Date("2026-01-01"), isClosed: false,
    } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.accountingAccount.upsert.mockResolvedValue({ id: "resultat" } as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 100, credit: 0, accountId: "bank", account: { code: "512000", label: "Banque", type: "5" } },
      { debit: 0, credit: 100, accountId: "capital", account: { code: "101000", label: "Capital", type: "1" } },
      { debit: 0.01, credit: 0, accountId: "client", account: { code: "411000", label: "Client", type: "4" } },
      { debit: 0, credit: 0.01, accountId: "loyers", account: { code: "706000", label: "Loyers", type: "7" } },
    ] as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "an" } as never);

    const result = await generateOpeningEntries(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(true);
    const lines = (prismaMock.journalEntry.create.mock.calls[0][0].data.lines as {
      create: Array<{ accountId: string; debit: number; credit: number }>;
    }).create;
    expect(lines).toContainEqual(expect.objectContaining({ accountId: "client", debit: 0.01, credit: 0 }));
    expect(linesBalanceInCents(lines)).toBe(true);
  });
});

describe("createFiscalYear — A121 : bornes et chevauchements", () => {
  beforeEach(() => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findUnique.mockResolvedValue(null);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);
    prismaMock.fiscalYear.create.mockResolvedValue({ id: "fy-new" } as never);
  });

  it("refuse un exercice aux dates inversées", async () => {
    const result = await createFiscalYear(SOCIETY_ID, { year: 2028, startDate: "2028-12-31", endDate: "2028-01-01" });
    expect(result.success).toBe(false);
    expect(result.error).toBe("La date de début (31/12/2028) est postérieure à la date de fin (01/01/2028)");
    expect(prismaMock.fiscalYear.create).not.toHaveBeenCalled();
  });

  it("refuse un exercice de plus de 24 mois et accepte 24 mois pile", async () => {
    const tooLong = await createFiscalYear(SOCIETY_ID, { year: 2026, startDate: "2026-01-01", endDate: "2028-01-01" });
    expect(tooLong.error).toMatch(/24 mois/);
    const twoYears = await createFiscalYear(SOCIETY_ID, { year: 2026, startDate: "2026-01-01", endDate: "2027-12-31" });
    expect(twoYears.success).toBe(true);
  });

  it("refuse 2027 du 01/07/2026 au 30/06/2027 qui chevauche 2026, en citant l'exercice", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      year: 2026, startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31"),
    } as never);
    const result = await createFiscalYear(SOCIETY_ID, { year: 2027, startDate: "2026-07-01", endDate: "2027-06-30" });
    expect(result).toEqual({
      success: false,
      error: "Cette période chevauche l'exercice 2026 (du 01/01/2026 au 31/12/2026)",
    });
    const lockSql = (prismaMock.$queryRaw.mock.calls[0][0] as unknown as string[]).join("?");
    expect(lockSql).toContain('FROM "Society"');
  });

  it("deux créations simultanées qui se chevauchent : une seule aboutit", async () => {
    serializedTransactions();
    const years: Array<{ year: number; startDate: Date; endDate: Date }> = [];
    prismaMock.fiscalYear.findFirst.mockImplementation((async ({ where }: {
      where: { startDate: { lt: Date }; endDate: { gte: Date } };
    }) => years.find((fy) => fy.startDate < where.startDate.lt && fy.endDate >= where.endDate.gte) ?? null) as never);
    prismaMock.fiscalYear.create.mockImplementation((async ({ data }: { data: { year: number; startDate: Date; endDate: Date } }) => {
      years.push(data);
      return { id: `fy-${data.year}` };
    }) as never);

    const results = await Promise.all([
      createFiscalYear(SOCIETY_ID, { year: 2026, startDate: "2026-01-01", endDate: "2026-12-31" }),
      createFiscalYear(SOCIETY_ID, { year: 2027, startDate: "2026-07-01", endDate: "2027-06-30" }),
    ]);

    expect(years).toHaveLength(1);
    expect(results.filter((r) => r.success)).toHaveLength(1);
  });

  it("la recherche de l'exercice d'une date refuse l'ambiguïté au lieu de prendre le premier", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "fy-2026", isClosed: false } as never);
    prismaMock.fiscalYear.count.mockResolvedValue(2);
    prismaMock.fiscalYear.findMany.mockResolvedValue([{ year: 2026 }, { year: 2027 }] as never);

    await expect(findFiscalYearForDate(prismaMock, SOCIETY_ID, new Date("2026-09-15T10:00:00Z")))
      .rejects.toThrow(AmbiguousFiscalYearError);
    await expect(findFiscalYearForDate(prismaMock, SOCIETY_ID, new Date("2026-09-15T10:00:00Z")))
      .rejects.toThrow("Plusieurs exercices couvrent le 15/09/2026 (2026, 2027)");
  });
});
