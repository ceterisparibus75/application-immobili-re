/**
 * Validation, clôture et numérotation FEC — audit externe du 16/12/2026
 * (A294, A295, A296). Chaque test reprend le scénario du rapport.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
// Révisions : toute révision validée est à jour (le sujet n'est pas A161).
vi.mock("@/lib/account-review-fingerprint", () => ({
  emptyMovementFingerprint: () => ({}),
  loadAccountMovementFingerprints: vi.fn().mockResolvedValue(new Map()),
  reviewFreshness: () => "CURRENT",
}));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { createJournalEntry, deleteJournalEntry, validateJournalEntries, validateJournalEntry } from "./accounting-journal-entries";
import { closeFiscalYear, generateOpeningEntries } from "./accounting-fiscal-years";
import { generateJournalEntry } from "./bank-reconciliation-mutations";
import { mockDraftEntryLocks } from "@/test/draft-entry-locks";
import { bulkImportJournalEntries } from "./accounting-import";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const FISCAL_YEAR_ID = "clh3x2z4k0001qh8g7z1y2v3u";

/** Transactions sérialisées avec annulation de l'état en cas d'erreur. */
function serializedTransactions(snapshot: () => () => void) {
  let chain: Promise<unknown> = Promise.resolve();
  prismaMock.$transaction.mockImplementation(((arg: unknown) => {
    if (Array.isArray(arg)) return Promise.all(arg);
    const fn = arg as (tx: typeof prismaMock) => Promise<unknown>;
    const run = chain.then(async () => {
      const restore = snapshot();
      try {
        return await fn(prismaMock);
      } catch (error) {
        restore();
        throw error;
      }
    });
    chain = run.catch(() => undefined);
    return run;
  }) as never);
}

describe("A294 / A295 — validation écriture par écriture, au centime", () => {
  beforeEach(() => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.journalEntry.update.mockResolvedValue({} as never);
    prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  function draft(id: string, lines: Array<{ debit: number; credit: number }>) {
    return { id, status: "BROUILLON", piece: `P-${id}`, fiscalYear: { isClosed: false }, lines };
  }

  it("A294 : la validation unitaire refuse un brouillon importé déséquilibré (100 / 105)", async () => {
    const entry = draft("e1", [{ debit: 100, credit: 0 }, { debit: 0, credit: 105 }]);
    prismaMock.journalEntry.findFirst.mockResolvedValue(entry as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue(entry.lines as never);
    prismaMock.$queryRaw.mockResolvedValue([{ status: "BROUILLON" }] as never);

    const result = await validateJournalEntry(SOCIETY_ID, "e1");

    expect(result.success).toBe(false);
    expect(result.success ? "" : result.error).toMatch(/déséquilibrée/);
    expect(prismaMock.journalEntry.update).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.updateMany).not.toHaveBeenCalled();
  });

  it("A295 : la validation groupée refuse deux écritures inverses de 10,00 / 10,01 €", async () => {
    const e1 = "clh3x2z4k0002qh8g7z1y2v3a";
    const e2 = "clh3x2z4k0003qh8g7z1y2v3b";
    prismaMock.journalEntry.findMany.mockResolvedValue([
      draft(e1, [{ debit: 10, credit: 0 }, { debit: 0, credit: 10.01 }]),
      draft(e2, [{ debit: 10.01, credit: 0 }, { debit: 0, credit: 10 }]),
    ] as never);

    const result = await validateJournalEntries(SOCIETY_ID, [e1, e2]);

    expect(result.success).toBe(false);
    expect(result.success ? "" : result.error).toMatch(new RegExp(`P-${e1}.*écart 0,01 €`));
    expect(prismaMock.journalEntry.updateMany).not.toHaveBeenCalled();
  });

  it("A295 : la saisie refuse 10,00 / 10,01 € avec un message explicite (pas une erreur générique)", async () => {
    const result = await createJournalEntry(SOCIETY_ID, {
      journalType: "OD",
      entryDate: "2025-03-15",
      label: "Test",
      lines: [
        { accountId: "a1", debit: 10, credit: 0 },
        { accountId: "a2", debit: 0, credit: 10.01 },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.success ? "" : result.error).toMatch(/n'est pas équilibrée.*écart 0,01 €/);
  });
});

describe("A294 / A296 — clôture", () => {
  type EntryState = {
    id: string;
    piece: string;
    status: string;
    isValidated: boolean;
    fecEcritureNum: string | null;
    journalType?: string;
    validatedAt?: string;
    lines: Array<{ id: string; debit: number; credit: number; accountId: string; fecFrozenRow: string | null }>;
  };
  let state: { isClosed: boolean; entries: EntryState[] };
  let failNumbering: boolean;

  function balancedEntries(): EntryState[] {
    return [
      {
        id: "e1", piece: "P1", status: "VALIDEE", isValidated: true, fecEcritureNum: null,
        lines: [
          { id: "l1", debit: 100, credit: 0, accountId: "a", fecFrozenRow: null },
          { id: "l2", debit: 0, credit: 100, accountId: "b", fecFrozenRow: null },
        ],
      },
      {
        id: "e2", piece: "P2", status: "VALIDEE", isValidated: true, fecEcritureNum: null,
        lines: [
          { id: "l3", debit: 50, credit: 0, accountId: "a", fecFrozenRow: null },
          { id: "l4", debit: 0, credit: 50, accountId: "b", fecFrozenRow: null },
        ],
      },
    ];
  }

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    state = { isClosed: false, entries: balancedEntries() };
    failNumbering = false;
    serializedTransactions(() => {
      const copy = JSON.parse(JSON.stringify(state)) as typeof state;
      return () => { state = copy; };
    });

    prismaMock.society.findUnique.mockResolvedValue({ siret: "12345678900012" } as never);
    prismaMock.fiscalYear.findFirst.mockImplementation((async () => ({
      id: FISCAL_YEAR_ID, year: 2025, isClosed: state.isClosed,
      startDate: new Date("2025-01-01T00:00:00.000Z"), endDate: new Date("2025-12-31T00:00:00.000Z"),
    })) as never);
    prismaMock.$queryRaw.mockImplementation((async () => [{ isClosed: state.isClosed, year: 2025 }]) as never);
    prismaMock.journalEntry.count.mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
      if (where.status === "BROUILLON") return state.entries.filter((e) => e.status === "BROUILLON").length;
      if (where.OR) return state.entries.filter((e) => !e.isValidated || e.status === "BROUILLON").length;
      return 0;
    }) as never);
    prismaMock.journalEntryLine.count.mockResolvedValue(0);
    prismaMock.fixedAssetDepreciationLine.count.mockResolvedValue(0);
    prismaMock.accountReview.findMany.mockResolvedValue([
      { accountId: "a", reviewedFingerprint: {} },
      { accountId: "b", reviewedFingerprint: {} },
    ] as never);
    prismaMock.accountReview.count.mockResolvedValue(0);

    prismaMock.journalEntryLine.findMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
      if (where.OR) return []; // lettrage : aucun groupe
      return state.entries.flatMap((e) => e.lines.map((l) => ({ ...l, journalEntryId: e.id })));
    }) as never);
    prismaMock.journalEntry.findMany.mockImplementation((async (args: { where: Record<string, unknown>; include?: unknown }) => {
      const where = args.where;
      if (where.lines) return []; // écritures sans lignes
      const idFilter = (where.id as { in?: string[] } | undefined)?.in;
      let rows = state.entries;
      if (idFilter) rows = rows.filter((e) => idFilter.includes(e.id));
      if (where.isValidated === true) rows = rows.filter((e) => e.isValidated);
      if (where.OR) rows = rows.filter((e) => !e.isValidated || e.status === "BROUILLON");
      return rows.map((e) => ({
        ...e,
        societyId: SOCIETY_ID,
        journalType: e.journalType ?? "OD",
        entryDate: new Date("2025-06-01T00:00:00.000Z"),
        label: `Écriture ${e.piece}`,
        reference: null,
        validatedAt: new Date(e.validatedAt ?? "2025-06-02T00:00:00.000Z"),
        createdAt: new Date("2025-06-01T00:00:00.000Z"),
        bankTransaction: null,
        lines: e.lines.map((l) => ({
          ...l,
          label: null,
          letteringCode: null,
          lettrage: null,
          letteredAt: null,
          auxiliaryProprietaireId: null,
          auxiliaryProprietaire: null,
          account: { code: l.accountId === "a" ? "512000" : "706100", label: l.accountId === "a" ? "Banque" : "Loyers" },
        })),
      }));
    }) as never);

    prismaMock.fiscalYear.updateMany.mockImplementation((async ({ where }: { where: { isClosed?: boolean } }) => {
      if (where.isClosed === false && state.isClosed) return { count: 0 };
      state.isClosed = true;
      return { count: 1 };
    }) as never);
    prismaMock.journalEntry.updateMany.mockImplementation((async ({ where }: { where: { status?: { not: string } } }) => {
      let count = 0;
      for (const e of state.entries) {
        if (where.status?.not && e.status === where.status.not) continue;
        e.status = "CLOTUREE";
        count++;
      }
      return { count };
    }) as never);
    // Ancien chemin de numérotation (une requête par écriture).
    prismaMock.journalEntry.update.mockImplementation((async () => {
      if (failNumbering) throw new Error("connexion perdue");
      return {};
    }) as never);
    // Numérotation et figement en masse (UPDATE … FROM unnest(…)).
    prismaMock.$executeRaw.mockImplementation((async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      const [ids, payload] = values as [string[], string[]];
      if (sql.includes('"fecEcritureNum"')) {
        if (failNumbering) throw new Error("connexion perdue");
        ids.forEach((id, i) => {
          const e = state.entries.find((x) => x.id === id);
          if (e && !e.fecEcritureNum) e.fecEcritureNum = payload[i];
        });
        return ids.length;
      }
      if (sql.includes('"fecFrozenRow"')) {
        ids.forEach((id, i) => {
          for (const e of state.entries) for (const l of e.lines) if (l.id === id && !l.fecFrozenRow) l.fecFrozenRow = payload[i];
        });
        return ids.length;
      }
      return 0;
    }) as never);
  });

  it("A294 : deux écritures déséquilibrées qui se compensent bloquent la clôture, avec la liste des écritures", async () => {
    state.entries[0].lines[1].credit = 105; // 100 / 105
    state.entries[1].lines[0].debit = 55; //   55 / 50 → total 155 / 155
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result.success).toBe(false);
    const error = result.success ? "" : result.error;
    expect(error).toMatch(/2 écriture\(s\)/);
    expect(error).toMatch(/P1/);
    expect(error).toMatch(/P2/);
    expect(state.isClosed).toBe(false);
  });

  it("A296 : une panne de la numérotation ne laisse pas l'exercice clôturé ; le nouvel essai numérote", async () => {
    failNumbering = true;
    const first = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(first.success).toBe(false);
    expect(state.isClosed).toBe(false);
    expect(state.entries.every((e) => e.fecEcritureNum === null)).toBe(true);

    failNumbering = false;
    const retry = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(retry).toEqual({ success: true });
    expect(state.isClosed).toBe(true);
    expect(state.entries.map((e) => e.fecEcritureNum)).toEqual(["00000001", "00000002"]);
    // Libellés figés dans la même transaction (A297).
    expect(state.entries.every((e) => e.lines.every((l) => l.fecFrozenRow?.split("\t")[2] === e.fecEcritureNum))).toBe(true);
  });

  it("A2 : la reprise refuse un exercice clos contenant une écriture non validée et la cite", async () => {
    state.isClosed = true;
    for (const e of state.entries) e.status = "CLOTUREE";
    state.entries[1].isValidated = false; // clôturée par l'ancien code sans validation
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result.success).toBe(false);
    expect(result.success ? "" : result.error).toMatch(/1 écriture\(s\) non validée\(s\).*pièce P2/);
    expect(state.entries.every((e) => e.fecEcritureNum === null)).toBe(true);
  });

  it("A6 : à-nouveaux numérotés en premier, puis ordre chronologique de validation", async () => {
    state.entries[0].validatedAt = "2025-09-01T00:00:00.000Z";
    state.entries[1].validatedAt = "2025-03-01T00:00:00.000Z";
    state.entries.push({
      id: "e0", piece: "AN1", status: "VALIDEE", isValidated: true, fecEcritureNum: null,
      journalType: "AN", validatedAt: "2025-12-31T00:00:00.000Z",
      lines: [
        { id: "l5", debit: 10, credit: 0, accountId: "a", fecFrozenRow: null },
        { id: "l6", debit: 0, credit: 10, accountId: "b", fecFrozenRow: null },
      ],
    });
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result).toEqual({ success: true });
    const numbers = Object.fromEntries(state.entries.map((e) => [e.id, e.fecEcritureNum]));
    expect(numbers).toEqual({ e0: "00000001", e2: "00000002", e1: "00000003" });
  });

  it("A296 : un exercice clos par l'ancien code sans numérotation est repris (pas « déjà clôturé »)", async () => {
    state.isClosed = true;
    for (const e of state.entries) e.status = "CLOTUREE";
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result).toEqual({ success: true });
    expect(state.entries.map((e) => e.fecEcritureNum)).toEqual(["00000001", "00000002"]);
  });

  it("A296 : la reprise ne renumérote jamais une écriture déjà numérotée", async () => {
    state.isClosed = true;
    for (const e of state.entries) e.status = "CLOTUREE";
    state.entries[0].fecEcritureNum = "00000001";
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(result).toEqual({ success: true });
    expect(state.entries.map((e) => e.fecEcritureNum)).toEqual(["00000001", "00000002"]);
  });

  it("exercice clos, numéroté et figé : « déjà clôturé »", async () => {
    const ok = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(ok).toEqual({ success: true });
    const again = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);
    expect(again).toEqual({ success: false, error: "Cet exercice est déjà clôturé" });
  });
});

describe("A294 — modification d'un brouillon validé entre-temps", () => {
  it("la modification relit le statut sous le verrou et refuse un brouillon devenu validé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const { updateJournalEntry } = await import("./accounting-journal-entries");
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "e1", status: "BROUILLON" } as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: FISCAL_YEAR_ID, isClosed: false } as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([{ id: "a1" }, { id: "a2" }] as never);
    prismaMock.$queryRaw.mockResolvedValue([{ status: "VALIDEE" }] as never);

    const result = await updateJournalEntry(SOCIETY_ID, "e1", {
      journalType: "OD",
      entryDate: "2025-03-15",
      label: "Test",
      fiscalYearId: FISCAL_YEAR_ID,
      lines: [
        { accountId: "a1", debit: 10, credit: 0 },
        { accountId: "a2", debit: 0, credit: 10 },
      ],
    });

    expect(result).toEqual({ success: false, error: "Seules les écritures en brouillon peuvent être modifiées" });
    expect(prismaMock.journalEntryLine.deleteMany).not.toHaveBeenCalled();
  });
});

describe("A296 — clôture à reprendre visible dans la liste des exercices", () => {
  it("un exercice clos sans numérotation est signalé ; un exercice ouvert ne l'est pas", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const { getFiscalYears } = await import("./accounting-fiscal-years");
    prismaMock.fiscalYear.findMany.mockResolvedValue([
      { id: "fy2026", year: 2026, isClosed: false, startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31"), closedBy: null, closedAt: null },
      { id: "fy2025", year: 2025, isClosed: true, startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31"), closedBy: null, closedAt: new Date() },
    ] as never);
    prismaMock.journalEntry.count.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
      ("fecEcritureNum" in where ? 3 : 0)) as never);
    prismaMock.$queryRaw.mockResolvedValue([{ count: BigInt(0) }] as never);

    const result = await getFiscalYears(SOCIETY_ID);

    expect(result.success).toBe(true);
    const [open, closed] = result.data ?? [];
    expect(open.closeFinalization).toBeNull();
    expect(closed.closeFinalization).toEqual({
      unlockedEntries: 0, unnumberedEntries: 3, unvalidatedEntries: 0, unfrozenLines: 0, pending: true,
    });
  });
});

describe("A2 — verrou partagé de l'exercice à la création", () => {
  it("requireOpenFiscalYearIdForDate relit l'exercice sous verrou et refuse s'il vient d'être clôturé", async () => {
    const { requireOpenFiscalYearIdForDate, ClosedFiscalYearError } = await import("@/lib/accounting-period");
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: FISCAL_YEAR_ID, isClosed: false } as never);
    prismaMock.fiscalYear.count.mockResolvedValue(1);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: true }] as never);
    await expect(requireOpenFiscalYearIdForDate(prismaMock, SOCIETY_ID, new Date("2025-03-15"))).rejects.toBeInstanceOf(ClosedFiscalYearError);
    const sql = (prismaMock.$queryRaw.mock.calls[0]?.[0] as unknown as string[]).join("?");
    expect(sql).toMatch(/FOR SHARE/);
  });

  it("createJournalEntry : exercice clôturé pendant la saisie → refus, rien n'est créé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: FISCAL_YEAR_ID, isClosed: false } as never);
    prismaMock.fiscalYear.count.mockResolvedValue(1);
    prismaMock.accountingAccount.findMany.mockResolvedValue([{ id: "clh3x2z4k0010qh8g7z1y2v3a" }, { id: "clh3x2z4k0011qh8g7z1y2v3b" }] as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: true }] as never);
    const result = await createJournalEntry(SOCIETY_ID, {
      journalType: "OD",
      entryDate: "2025-03-15",
      label: "Test",
      lines: [
        { accountId: "clh3x2z4k0010qh8g7z1y2v3a", debit: 10, credit: 0 },
        { accountId: "clh3x2z4k0011qh8g7z1y2v3b", debit: 0, credit: 10 },
      ],
    });
    expect(result).toEqual({ success: false, error: "Impossible de créer une écriture dans un exercice clôturé" });
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});

describe("A3 — la date appartient à l'exercice de l'écriture", () => {
  it("saisie dans un exercice choisi qui ne contient pas la date : refus explicite", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID, year: 2025, isClosed: false,
      startDate: new Date("2025-01-01T00:00:00.000Z"), endDate: new Date("2025-12-31T00:00:00.000Z"),
    } as never);
    const result = await createJournalEntry(SOCIETY_ID, {
      journalType: "OD",
      entryDate: "2026-01-05",
      label: "Test",
      fiscalYearId: FISCAL_YEAR_ID,
      lines: [
        { accountId: "clh3x2z4k0010qh8g7z1y2v3a", debit: 10, credit: 0 },
        { accountId: "clh3x2z4k0011qh8g7z1y2v3b", debit: 0, credit: 10 },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.success ? "" : result.error).toBe(
      "La date de l'écriture (05/01/2026) est hors de l'exercice 2025 (du 01/01/2025 au 31/12/2025) : changez la date ou l'exercice."
    );
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("modification : l'exercice est recalculé d'après la date, l'exercice d'origine envoyé est ignoré", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const { updateJournalEntry } = await import("./accounting-journal-entries");
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "e1", status: "BROUILLON" } as never);
    // Recherche par date → exercice 2026.
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "fy-2026", isClosed: false } as never);
    prismaMock.fiscalYear.count.mockResolvedValue(1);
    prismaMock.accountingAccount.findMany.mockResolvedValue([{ id: "clh3x2z4k0010qh8g7z1y2v3a" }, { id: "clh3x2z4k0011qh8g7z1y2v3b" }] as never);
    prismaMock.$queryRaw.mockResolvedValue([] as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([] as never);
    prismaMock.journalEntry.update.mockResolvedValue({} as never);

    const result = await updateJournalEntry(SOCIETY_ID, "e1", {
      journalType: "OD",
      entryDate: "2026-01-05",
      label: "Test",
      fiscalYearId: FISCAL_YEAR_ID, // exercice 2025 prérempli par le formulaire
      lines: [
        { accountId: "clh3x2z4k0010qh8g7z1y2v3a", debit: 10, credit: 0 },
        { accountId: "clh3x2z4k0011qh8g7z1y2v3b", debit: 0, credit: 10 },
      ],
    });
    expect(result.success).toBe(true);
    expect(prismaMock.journalEntry.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ fiscalYearId: "fy-2026" }) })
    );
  });

  it("clôture : une écriture datée hors de son exercice est un point bloquant", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const { getFiscalYearCloseChecklist } = await import("./accounting-fiscal-years");
    prismaMock.fiscalYear.findFirst.mockResolvedValue({
      id: FISCAL_YEAR_ID, year: 2025, isClosed: false,
      startDate: new Date("2025-01-01T00:00:00.000Z"), endDate: new Date("2025-12-31T00:00:00.000Z"),
    } as never);
    prismaMock.journalEntry.count.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
      ("NOT" in where ? 1 : 0)) as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([] as never);
    const result = await getFiscalYearCloseChecklist(SOCIETY_ID, FISCAL_YEAR_ID);
    const check = result.data?.checks.find((c) => c.key === "outOfYear");
    expect(check?.status).toBe("BLOCKING");
    expect(check?.detail).toMatch(/1 écriture\(s\) hors exercice/);
    expect(result.data?.canClose).toBe(false);
  });
});

describe("Relecture A294 (A2) — import : exercice verrouillé dans la transaction de chaque écriture", () => {
  const importEntry = {
    journalType: "OD",
    entryDate: "2025-03-15",
    piece: "IMP-1",
    label: "Import",
    lines: [
      { accountCode: "411000", debit: 10, credit: 0 },
      { accountCode: "706000", debit: 0, credit: 10 },
    ],
  };

  function importTx(isClosed: boolean) {
    const tx = {
      fiscalYear: prismaMock.fiscalYear,
      $queryRaw: vi.fn().mockResolvedValue([{ isClosed }]),
      $executeRaw: vi.fn().mockResolvedValue(1),
      journalEntry: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: "imported-1" }),
      },
    };
    prismaMock.$transaction.mockImplementation((async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) as never);
    return tx;
  }

  beforeEach(() => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: "clh3x2z4k0010qh8g7z1y2v3a", code: "411000" },
      { id: "clh3x2z4k0011qh8g7z1y2v3b", code: "706000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: FISCAL_YEAR_ID, isClosed: false } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    // Pré-contrôle hors transaction : exercice encore ouvert.
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
  });

  it("l'écriture est créée par la transaction qui a pris FOR SHARE sur l'exercice", async () => {
    const tx = importTx(false);
    const result = await bulkImportJournalEntries(SOCIETY_ID, [importEntry]);

    expect(result.success && result.data?.imported).toBe(1);
    const sql = (tx.$queryRaw.mock.calls[0]?.[0] as unknown as string[]).join("?");
    expect(sql).toMatch(/FOR SHARE/);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.journalEntry.create.mock.invocationCallOrder[0]);
    expect(tx.journalEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ fiscalYearId: FISCAL_YEAR_ID }) }));
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("exercice clôturé pendant l'import (relu sous verrou) : écriture écartée avec le motif, rien n'est créé", async () => {
    const tx = importTx(true);
    const result = await bulkImportJournalEntries(SOCIETY_ID, [importEntry]);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data?.imported).toBe(0);
    expect(result.data?.skippedDetails[0]?.reason).toBe("Impossible de créer une écriture dans un exercice clôturé");
    expect(tx.journalEntry.create).not.toHaveBeenCalled();
  });
});

describe("Relecture du chantier (R3, R4/A313, R5, A314)", () => {
  it("R3 generateOpeningEntries : exercice cible relu clôturé sous FOR UPDATE → refus, aucune écriture", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "src", year: 2025, startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31"), isClosed: true } as never);
    prismaMock.fiscalYear.findUnique.mockResolvedValue({ id: "tgt", year: 2026, startDate: new Date("2026-01-01"), isClosed: false } as never);
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 100, credit: 0, accountId: "a411", account: { code: "411000", label: "L", type: "4" } },
      { debit: 0, credit: 100, accountId: "a512", account: { code: "512000", label: "B", type: "5" } },
    ] as never);
    prismaMock.$queryRaw.mockResolvedValue([{ id: "tgt", isClosed: true }] as never);
    const r = await generateOpeningEntries(SOCIETY_ID, "src");
    expect(r).toEqual({ success: false, error: "L'exercice 2026 est clôturé : ses à-nouveaux ne peuvent plus être générés." });
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("R4 / A313 deleteJournalEntry : brouillon validé entre la lecture et la transaction → refus, rien n'est supprimé", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID, { comptabilite: ["delete"] });
    const entry = { id: "e", status: "BROUILLON", piece: "P", label: "L", lines: [], fiscalYear: { isClosed: false } };
    prismaMock.journalEntry.findFirst.mockImplementation((async () => ({ ...entry })) as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
    // La validation concurrente passe entre la lecture de l'écran et la transaction.
    prismaMock.$transaction.mockImplementationOnce((async (fn: (tx: typeof prismaMock) => Promise<unknown>) => {
      entry.status = "VALIDEE";
      return fn(prismaMock);
    }) as never);
    mockDraftEntryLocks();
    prismaMock.journalEntry.findMany.mockImplementation((async () => [
      { id: "e", piece: "P", status: entry.status, isValidated: entry.status !== "BROUILLON", fiscalYearId: FISCAL_YEAR_ID, fiscalYear: { isClosed: false } },
    ]) as never);

    const r = await deleteJournalEntry(SOCIETY_ID, "e");

    expect(r).toEqual({
      success: false,
      error: "Impossible de supprimer l'écriture P : elle est validée ou clôturée (seul un brouillon se supprime).",
    });
    expect(prismaMock.journalEntry.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.delete).not.toHaveBeenCalled();
    // Ordre des verrous : exercice (FOR SHARE) puis écriture (FOR UPDATE).
    const sqls = prismaMock.$queryRaw.mock.calls.map((c) => (c[0] as unknown as string[]).join("?"));
    expect(sqls.findIndex((q) => q.includes("FOR SHARE"))).toBeLessThan(sqls.findIndex((q) => q.includes('FROM "JournalEntry"')));
  });

  it("R4 deleteJournalEntry : exercice relu clôturé sous verrou → refus", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID, { comptabilite: ["delete"] });
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "e", status: "BROUILLON", piece: "P", label: "L" } as never);
    mockDraftEntryLocks({}, { fiscalYearId: FISCAL_YEAR_ID });
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: true }] as never);
    const r = await deleteJournalEntry(SOCIETY_ID, "e");
    expect(r).toEqual({ success: false, error: "Impossible de supprimer l'écriture : son exercice est clôturé." });
    expect(prismaMock.journalEntry.deleteMany).not.toHaveBeenCalled();
  });

  it("R5 generateJournalEntry : création et liaison dans une transaction, FOR SHARE pris par cette transaction", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ isClosed: false }]),
      fiscalYear: prismaMock.fiscalYear,
      // Compte locataire cherché dans le plan avant d'être créé (premier 411, sinon 411000).
      accountingAccount: {
        findFirst: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockImplementation(async (a: { create: { code: string } }) => ({ id: "acc-" + a.create.code })),
      },
      bankTransaction: {
        findFirst: vi.fn().mockResolvedValue({ id: "t", amount: -50, isReconciled: false, journalEntryId: null }),
        update: vi.fn().mockResolvedValue({}),
      },
      journalEntry: { create: vi.fn().mockResolvedValue({ id: "je" }) },
    };
    prismaMock.$transaction.mockImplementation((async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) as never);
    prismaMock.bankTransaction.findFirst.mockResolvedValue({
      id: "t", amount: -50, label: "Achat", category: null, reference: null, journalEntryId: null,
      transactionDate: new Date("2026-06-01"), bankAccountId: "b", bankAccount: { id: "b", name: "Banque", iban: null },
      reconciliations: [],
    } as never);

    const r = await generateJournalEntry(SOCIETY_ID, "t");

    expect(r).toEqual({ success: true, data: { id: "je" } });
    const sqls = tx.$queryRaw.mock.calls.map((c) => (c[0] as unknown as string[]).join("?"));
    expect(sqls.some((q) => q.includes("FOR SHARE"))).toBe(true);
    expect(tx.journalEntry.create).toHaveBeenCalled();
    expect(tx.bankTransaction.update).toHaveBeenCalledWith(expect.objectContaining({ data: { journalEntryId: "je" } }));
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("A314 deux imports simultanés de la même pièce : un seul brouillon (verrou consultatif après l'exercice, doublon relu dedans)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: "clh3x2z4k0010qh8g7z1y2v3a", code: "411000" },
      { id: "clh3x2z4k0011qh8g7z1y2v3b", code: "706000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: FISCAL_YEAR_ID, isClosed: false } as never);
    const rows: unknown[] = [];
    const order: string[] = [];
    // Verrou consultatif simulé : les transactions qui le prennent s'enchaînent.
    let advisory: Promise<void> = Promise.resolve();
    prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let previous!: Promise<void>;
      const tx = {
        fiscalYear: prismaMock.fiscalYear,
        $queryRaw: vi.fn().mockImplementation(async () => { order.push("exercice"); return [{ isClosed: false }]; }),
        $executeRaw: vi.fn().mockImplementation(async (q: string[]) => {
          expect(q.join("?")).toMatch(/pg_advisory_xact_lock/);
          order.push("cle");
          previous = advisory;
          advisory = held;
          await previous;
          return 1;
        }),
        journalEntry: {
          findFirst: vi.fn().mockImplementation(async () => rows[0] ?? null),
          create: vi.fn().mockImplementation(async ({ data }: { data: unknown }) => { rows.push(data); return data; }),
        },
      };
      try {
        return await fn(tx);
      } finally {
        release();
      }
    }) as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
    const input = { journalType: "OD", entryDate: "2025-03-15", label: "Import", piece: "IMP-1", lines: [
      { accountCode: "411000", debit: 10, credit: 0 },
      { accountCode: "706000", debit: 0, credit: 10 },
    ] };

    const res = await Promise.all([bulkImportJournalEntries(SOCIETY_ID, [input]), bulkImportJournalEntries(SOCIETY_ID, [input])]);

    expect(res.map((r) => r.success && r.data?.imported).sort()).toEqual([0, 1]);
    expect(rows).toHaveLength(1);
    expect(res.some((r) => r.success && r.data?.skippedDetails[0]?.reason === "Écriture déjà présente")).toBe(true);
    // Verrou d'exercice avant la clé d'import, dans chaque transaction.
    expect(order.indexOf("exercice")).toBeLessThan(order.indexOf("cle"));
  });
});

describe("Relecture finale de b2794670", () => {
  it("deleteJournalEntry : transaction bancaire liée verrouillée AVANT l'exercice et l'écriture", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID, { comptabilite: ["delete"] });
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "e", status: "BROUILLON", piece: "P", label: "L" } as never);
    mockDraftEntryLocks({}, { fiscalYearId: FISCAL_YEAR_ID });
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([] as never);
    prismaMock.fixedAssetDepreciationLine.findMany.mockResolvedValue([] as never);

    const r = await deleteJournalEntry(SOCIETY_ID, "e");

    expect(r.success).toBe(true);
    const sqls = prismaMock.$queryRaw.mock.calls.map((c) => (c[0] as unknown as string[]).join("?"));
    const bank = sqls.findIndex((q) => q.includes('FROM "BankTransaction"') && q.includes("FOR UPDATE"));
    const fiscalYear = sqls.findIndex((q) => q.includes('FROM "FiscalYear"'));
    const entry = sqls.findIndex((q) => q.includes('FROM "JournalEntry"') && !q.includes("JournalEntryLine"));
    expect(bank).toBe(0);
    expect(bank).toBeLessThan(fiscalYear);
    expect(fiscalYear).toBeLessThan(entry);
  });

  it("import sans pièce : doublon cherché sur le libellé tronqué à 255 caractères, comme stocké", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: "clh3x2z4k0010qh8g7z1y2v3a", code: "411000" },
      { id: "clh3x2z4k0011qh8g7z1y2v3b", code: "706000" },
    ] as never);
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: FISCAL_YEAR_ID, isClosed: false } as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
    const longLabel = "L".repeat(300);
    prismaMock.journalEntry.findFirst.mockImplementation((async (args: { where: { label?: string } }) =>
      args.where.label === longLabel.slice(0, 255) ? { id: "deja-la" } : null) as never);

    const r = await bulkImportJournalEntries(SOCIETY_ID, [{
      journalType: "OD", entryDate: "2025-03-15", label: longLabel, lines: [
        { accountCode: "411000", debit: 10, credit: 0 },
        { accountCode: "706000", debit: 0, credit: 10 },
      ],
    }]);

    expect(r.success && r.data?.imported).toBe(0);
    expect(r.success && r.data?.skippedDetails[0]?.reason).toBe("Écriture déjà présente");
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});
