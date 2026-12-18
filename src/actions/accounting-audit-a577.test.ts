/**
 * Audit A573–A597 du 17/12/2026, anomalies A577 à A581 (comptabilité et
 * lettrage) : chaque scénario de l'audit est rejoué et inversé — le défaut ne
 * doit plus se produire. À lancer sous TZ=UTC (production) ET TZ=Europe/Paris.
 */
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock as db } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import {
  attachOrphansToFiscalYear,
  createCoveringFiscalYearAndAttach,
  listOrphanJournalEntries,
} from "@/actions/orphan-journal-entries";
import { getAccountsAnomalyCounts } from "@/actions/account-review";
import { getLetteringSuggestions } from "@/actions/lettering";
import { detectAccountAnomalies } from "@/lib/account-anomalies";
import {
  computeRevenueReclassification,
  type ReclassificationEntryInput,
} from "@/lib/accounting-reclassification";
import { coveringFiscalYearBounds } from "@/lib/fiscal-year-period";
import { toAccountingDateKey } from "@/lib/accounting-dates";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const ACCOUNT_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const FY = {
  id: "fy",
  year: 2026,
  startDate: new Date("2026-01-01"),
  endDate: new Date("2026-12-31"),
  isClosed: false,
};

/** Texte des fragments `Prisma.sql` passés en valeurs d'une requête brute. */
function fragmentsOf(call: unknown[]): string {
  return call
    .slice(1)
    .map((value) => String((value as { sql?: unknown } | null)?.sql ?? ""))
    .join(" ");
}

function sqlOf(query: unknown): string {
  return Array.isArray(query) ? (query as string[]).join("?") : String((query as { sql?: string })?.sql ?? "");
}

beforeEach(() => {
  mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
});

// ---------------------------------------------------------------------------
// A577 — reclassement : la remise suit le loyer
// ---------------------------------------------------------------------------
describe("A577 — reclassement du loyer commercial avec remise", () => {
  const targetAccounts = {
    LOYER_COMMERCIAL: { code: "706200", label: "Loyers commerciaux" },
  } as never;

  function entry(overrides: {
    invoiceType?: string;
    totalTTC: number;
    lines: { label: string; totalHT: number; accountingAccountCode: string | null }[];
    postedLines: ReclassificationEntryInput["lines"];
  }): ReclassificationEntryInput {
    const date = new Date("2026-11-02T10:00:00Z");
    return {
      entryId: "je",
      fiscalYearId: FY.id,
      status: "VALIDEE",
      entryDate: date,
      invoice: {
        id: "fact",
        invoiceNumber: "F01",
        issueDate: date,
        invoiceType: overrides.invoiceType ?? "APPEL_LOYER",
        originInvoiceType: null,
        totalTTC: overrides.totalTTC,
        lease: { leaseType: "COMMERCIAL_369", destination: "COMMERCE" },
        lines: overrides.lines,
      },
      lines: overrides.postedLines,
    };
  }

  it("loyer 1 000 € moins remise 100 € : 900 € reclassés, rien ne reste au 706100", () => {
    const lines = [
      { label: "Loyer novembre", totalHT: 1000, accountingAccountCode: null },
      { label: "Remise sur loyer", totalHT: -100, accountingAccountCode: null },
    ];
    const result = computeRevenueReclassification({
      odDate: new Date("2026-12-15T10:00:00Z"),
      fiscalYears: [FY],
      targetAccounts,
      entries: [
        entry({
          totalTTC: 900,
          lines,
          // Écriture historique équilibrée : remise au débit du 706100 (A274).
          postedLines: [
            { accountCode: "411000", debit: 900, credit: 0, label: "Client" },
            { accountCode: "706100", label: "Loyer novembre", debit: 0, credit: 1000 },
            { accountCode: "706100", label: "Remise sur loyer", debit: 100, credit: 0 },
          ],
        }),
      ],
    });

    expect(result.totalAmount).toBe(900);
    expect(result.targets).toEqual([
      expect.objectContaining({ accountCode: "706200", amount: 900 }),
    ]);
    expect(result.invoices).toEqual([{ invoiceId: "fact", invoiceNumber: "F01", amount: 900 }]);
  });

  it("avoir historique en montants positifs : retourné en bloc, comme à la comptabilisation", () => {
    const result = computeRevenueReclassification({
      odDate: new Date("2026-12-15T10:00:00Z"),
      fiscalYears: [FY],
      targetAccounts,
      entries: [
        entry({
          invoiceType: "AVOIR",
          totalTTC: 400,
          lines: [
            { label: "Loyer novembre", totalHT: 500, accountingAccountCode: null },
            { label: "Remise sur loyer", totalHT: -100, accountingAccountCode: null },
          ],
          postedLines: [
            { accountCode: "411000", debit: 0, credit: 400, label: "Client" },
            { accountCode: "706100", label: "Loyer novembre", debit: 500, credit: 0 },
            { accountCode: "706100", label: "Remise sur loyer", debit: 0, credit: 100 },
          ],
        }),
      ],
    });

    expect(result.totalAmount).toBe(-400);
  });

  it("remise passée au crédit par l'ancien code (sens contraire) : jamais déplacée", () => {
    const result = computeRevenueReclassification({
      odDate: new Date("2026-12-15T10:00:00Z"),
      fiscalYears: [FY],
      targetAccounts,
      entries: [
        entry({
          totalTTC: 900,
          lines: [
            { label: "Loyer novembre", totalHT: 1000, accountingAccountCode: null },
            { label: "Remise sur loyer", totalHT: -100, accountingAccountCode: null },
          ],
          postedLines: [
            { accountCode: "411000", debit: 900, credit: 0, label: "Client" },
            { accountCode: "706100", label: "Loyer novembre", debit: 0, credit: 1000 },
            { accountCode: "706100", label: "Remise sur loyer", debit: 0, credit: 100 },
          ],
        }),
      ],
    });

    // Le loyer est reclassé ; la remise, au crédit, ne correspond pas au signe
    // de la ligne de facture : elle reste au 706100 pour un traitement manuel.
    expect(result.totalAmount).toBe(1000);
  });
});

// ---------------------------------------------------------------------------
// A578 / A579 — écritures orphelines
// ---------------------------------------------------------------------------
type OrphanRow = { id: string; entryDate: Date };

function setupLockedOrphans(rows: OrphanRow[]) {
  db.$queryRaw.mockImplementation((async (query: unknown) => {
    const sql = sqlOf(query);
    if (sql.includes('FROM "JournalEntry"') && sql.includes("FOR UPDATE")) return rows;
    return [];
  }) as never);
  db.fiscalYear.findFirst.mockResolvedValue(null);
  db.fiscalYear.create.mockImplementation((async ({ data }: { data: Record<string, unknown> }) => ({
    id: "fy-new",
    ...data,
  })) as never);
  db.journalEntry.updateMany.mockImplementation((async ({ where }: { where: { id: { in: string[] } } }) => ({
    count: where.id.in.length,
  })) as never);
}

function perimeter(rows: OrphanRow[]) {
  const times = rows.map((row) => row.entryDate.getTime());
  return {
    count: rows.length,
    minDate: new Date(Math.min(...times)).toISOString(),
    maxDate: new Date(Math.max(...times)).toISOString(),
  };
}

describe("A578 — exercice couvrant calculé en jours de Paris", () => {
  it("1er janvier 2026 à 00 h 30 à Paris (31/12/2025 23 h 30 UTC) : exercice 2026", async () => {
    const rows = [{ id: "je1", entryDate: new Date("2026-01-01T00:30:00+01:00") }];
    setupLockedOrphans(rows);

    const result = await createCoveringFiscalYearAndAttach(SOCIETY_ID, perimeter(rows));

    expect(result).toEqual({ success: true, data: { fiscalYearId: "fy-new", year: 2026, attached: 1 } });
    const data = db.fiscalYear.create.mock.calls[0][0].data as { year: number; startDate: Date; endDate: Date };
    expect(data.year).toBe(2026);
    expect(toAccountingDateKey(data.startDate)).toBe("2026-01-01");
    expect(toAccountingDateKey(data.endDate)).toBe("2026-12-31");
  });

  it("le rattachement est limité aux orphelines verrouillées et à la période de l'exercice créé", async () => {
    const rows = [
      { id: "je1", entryDate: new Date("2026-03-01T10:00:00Z") },
      { id: "je2", entryDate: new Date("2026-12-31T23:30:00+01:00") },
    ];
    setupLockedOrphans(rows);

    const result = await createCoveringFiscalYearAndAttach(SOCIETY_ID, perimeter(rows));

    expect(result.success).toBe(true);
    const where = db.journalEntry.updateMany.mock.calls[0][0]!.where as {
      societyId: string;
      fiscalYearId: null;
      id: { in: string[] };
      entryDate: { gte: Date; lt: Date };
    };
    expect(where.societyId).toBe(SOCIETY_ID);
    expect(where.fiscalYearId).toBeNull();
    expect(where.id.in.sort()).toEqual(["je1", "je2"]);
    expect(toAccountingDateKey(where.entryDate.gte)).toBe("2026-01-01");
    expect(toAccountingDateKey(where.entryDate.lt)).toBe("2027-01-01");
    // Verrous : société (FOR NO KEY UPDATE, jamais FOR UPDATE), puis écritures
    // triées (un seul FOR UPDATE).
    const sqls = db.$queryRaw.mock.calls.map((call) => sqlOf(call[0]));
    expect(sqls[0]).toMatch(/FROM "Society"[\s\S]*FOR NO KEY UPDATE/);
    expect(sqls[1]).toMatch(/FROM "JournalEntry"[\s\S]*ORDER BY "id"[\s\S]*FOR UPDATE/);
  });

  it("calcul des bornes indépendant du fuseau du serveur", () => {
    const bounds = coveringFiscalYearBounds(
      new Date("2025-12-31T23:30:00Z"),
      new Date("2026-12-31T23:30:00Z")
    );
    // 31/12/2025 23 h 30 UTC = 1er janvier 2026 à Paris ; 31/12/2026 23 h 30
    // UTC = 1er janvier 2027 à Paris : l'exercice va jusqu'au 31/12/2027.
    expect(bounds.year).toBe(2026);
    expect(toAccountingDateKey(bounds.startDate)).toBe("2026-01-01");
    expect(toAccountingDateKey(bounds.endDate)).toBe("2027-12-31");
  });
});

describe("A579 — l'aperçu des orphelines et le rattachement portent sur le même périmètre", () => {
  it("2 001 orphelines : totaux et bornes complets dans l'aperçu, détail plafonné et signalé", async () => {
    const first = new Date("2025-01-01T10:00:00Z");
    const last = new Date("2026-07-01T10:00:00Z");
    db.userSociety.findMany.mockResolvedValue([{ societyId: SOCIETY_ID }] as never);
    (db.journalEntry.groupBy as unknown as Mock).mockResolvedValue([
      { societyId: SOCIETY_ID, _count: { _all: 2001 }, _min: { entryDate: first }, _max: { entryDate: last } },
    ]);
    db.society.findMany.mockResolvedValue([{ id: SOCIETY_ID, name: "SCI" }] as never);
    const rows = Array.from({ length: 2001 }, (_, i) => ({
      id: String(i).padStart(5, "0"),
      societyId: SOCIETY_ID,
      entryDate: i === 2000 ? last : first,
      journalType: "OD",
      piece: null,
      label: "x",
    }));
    // Détail : une seule requête, plafonnée par société (ROW_NUMBER).
    db.$queryRaw.mockImplementation((async () => rows.slice(0, 500)) as never);

    const list = await listOrphanJournalEntries();

    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    expect(sqlOf(db.$queryRaw.mock.calls[0][0])).toMatch(/ROW_NUMBER\(\) OVER \(PARTITION BY "societyId"/);
    expect(db.journalEntry.findMany).not.toHaveBeenCalled();

    expect(list.success).toBe(true);
    const group = list.data![0];
    expect(group.count).toBe(2001);
    expect(group.minDate).toEqual(first);
    expect(group.maxDate).toEqual(last);
    expect(group.entries).toHaveLength(500);
    expect(group.coveringYear).toBe(2025);
    expect(toAccountingDateKey(group.coveringEndDate)).toBe("2026-12-31");
  });

  it("orphelines modifiées depuis l'aperçu : refus, rien n'est créé ni rattaché", async () => {
    const shown = [{ id: "je1", entryDate: new Date("2025-01-01T10:00:00Z") }];
    const current = [...shown, { id: "je2", entryDate: new Date("2026-07-01T10:00:00Z") }];
    setupLockedOrphans(current);

    const result = await createCoveringFiscalYearAndAttach(SOCIETY_ID, perimeter(shown));

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/ont changé depuis l'affichage/);
    expect(db.fiscalYear.create).not.toHaveBeenCalled();
    expect(db.journalEntry.updateMany).not.toHaveBeenCalled();
  });

  it("périmètre absent ou invalide : refus, aucun exercice créé", async () => {
    const date = new Date("2025-01-01T10:00:00Z");
    setupLockedOrphans([{ id: "je1", entryDate: date }]);
    // Agrégat lu par l'ancien code : sans contrôle du périmètre, il créait
    // l'exercice et rattachait l'orpheline (ce test échoue sur ce code).
    db.journalEntry.aggregate.mockResolvedValue({ _min: { entryDate: date }, _max: { entryDate: date }, _count: 1 } as never);
    db.journalEntry.updateMany.mockResolvedValue({ count: 1 } as never);

    const result = await createCoveringFiscalYearAndAttach(SOCIETY_ID, {
      count: 1,
      minDate: "pas une date",
      maxDate: "2025-01-01T10:00:00.000Z",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Périmètre des écritures orphelines manquant ou invalide/);
    expect(db.fiscalYear.create).not.toHaveBeenCalled();
    expect(db.journalEntry.updateMany).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Relecture R17 (I1) — « Rattacher à un exercice existant » suit le même ordre
// de verrous que la création ; un interblocage est traduit en « recommencez ».
// ---------------------------------------------------------------------------
describe("R17 — rattachement à un exercice existant", () => {
  const FY_2026 = { id: "fy26", year: 2026, isClosed: false, startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31") };

  it("verrous : société, exercice (FOR SHARE), puis orphelines triées ; mise à jour limitée à ces id", async () => {
    db.fiscalYear.findFirst.mockResolvedValue(FY_2026 as never);
    db.$queryRaw.mockImplementation((async (query: unknown) => {
      const sql = sqlOf(query);
      if (sql.includes('FROM "FiscalYear"')) return [{ isClosed: false }];
      if (sql.includes('FROM "JournalEntry"')) return [{ id: "a" }, { id: "b" }];
      return [];
    }) as never);
    db.journalEntry.updateMany.mockImplementation((async ({ where }: { where: { id: { in: string[] } } }) => ({
      count: where.id.in.length,
    })) as never);

    const result = await attachOrphansToFiscalYear(SOCIETY_ID, FY_2026.id);

    expect(result).toEqual({ success: true, data: { updated: 2 } });
    const sqls = db.$queryRaw.mock.calls.map((call) => sqlOf(call[0]));
    expect(sqls).toHaveLength(3);
    expect(sqls[0]).toMatch(/FROM "Society"[\s\S]*FOR NO KEY UPDATE/);
    expect(sqls[1]).toMatch(/FROM "FiscalYear"[\s\S]*FOR SHARE/);
    expect(sqls[2]).toMatch(/FROM "JournalEntry"[\s\S]*ORDER BY "id"[\s\S]*FOR UPDATE/);
    const where = db.journalEntry.updateMany.mock.calls[0][0]!.where as { id: { in: string[] }; fiscalYearId: null };
    expect(where.id.in).toEqual(["a", "b"]);
    expect(where.fiscalYearId).toBeNull();
  });

  it.each([
    [
      "requête brute (P2010, code dans meta.driverAdapterError.cause)",
      Object.assign(new Error("Raw query failed."), {
        code: "P2010",
        meta: { driverAdapterError: { name: "DriverAdapterError", cause: { kind: "postgres", code: "40P01" } } },
      }),
    ],
    [
      "requête du client (DriverAdapterError, code dans cause)",
      Object.assign(new Error("Erreur de l'adaptateur"), { name: "DriverAdapterError", cause: { kind: "postgres", code: "40P01" } }),
    ],
  ])("interblocage PostgreSQL (40P01), forme Prisma 7 %s : message « recommencez »", async (_label, deadlock) => {
    // Messages sans « 40P01 » ni « deadlock » : seul le code structuré est lu.
    db.fiscalYear.findFirst.mockResolvedValue(FY_2026 as never);
    db.$transaction.mockRejectedValue(deadlock);

    const attach = await attachOrphansToFiscalYear(SOCIETY_ID, FY_2026.id);
    const create = await createCoveringFiscalYearAndAttach(SOCIETY_ID, {
      count: 1,
      minDate: "2026-03-01T10:00:00.000Z",
      maxDate: "2026-03-01T10:00:00.000Z",
    });

    for (const result of [attach, create]) {
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Recommencez/);
    }
  });
});

// ---------------------------------------------------------------------------
// A580 — lettrage : la référence commune prime
// ---------------------------------------------------------------------------
describe("A580 — suggestion de lettrage et référence commune", () => {
  function row(id: string, piece: string, date: string, debit: number) {
    return {
      id,
      debit,
      credit: 800 - debit,
      label: null,
      journalEntry: { piece, entryDate: new Date(date), reference: null, label: "" },
    };
  }

  it("A580 — FAC100 dans le libellé ne réserve pas le paiement à FAC10", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const credit = row("c2", "FAC100", "2026-02-02", 0);
    credit.journalEntry.label = "Paiement FAC100";
    db.journalEntryLine.findMany
      .mockResolvedValueOnce([row("d1", "FAC10", "2026-01-01", 800), row("d2", "FAC100", "2026-02-01", 800)] as never)
      .mockResolvedValueOnce([credit] as never);
    const result = await getLetteringSuggestions(SOCIETY_ID, ACCOUNT_ID);
    expect(result.data?.suggestions[0].lineIds).toEqual(["d2", "c2"]);
  });

  it("deux débits de 800 €, paiement référencé FAC200 : associé à FAC200", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    db.journalEntryLine.findMany
      .mockResolvedValueOnce([row("d1", "FAC100", "2026-01-01", 800), row("d2", "FAC200", "2026-02-01", 800)] as never)
      .mockResolvedValueOnce([row("c2", "FAC200", "2026-02-02", 0)] as never);

    const r = await getLetteringSuggestions(SOCIETY_ID, ACCOUNT_ID);

    expect(r.success).toBe(true);
    expect(r.data?.suggestions).toHaveLength(1);
    expect(r.data?.suggestions[0].lineIds).toEqual(["d2", "c2"]);
    expect(r.data?.suggestions[0].reason).toMatch(/Référence commune/);
  });

  // Test de NON-RÉGRESSION (passe aussi sur le code d'avant A580) : sans
  // référence commune, le départage chronologique est inchangé.
  it("sans référence commune : le débit le plus ancien reste servi en premier (non-régression)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    db.journalEntryLine.findMany
      .mockResolvedValueOnce([row("d1", "FAC100", "2026-01-01", 800), row("d2", "FAC200", "2026-02-01", 800)] as never)
      .mockResolvedValueOnce([row("c9", "VIR-9", "2026-02-02", 0)] as never);

    const r = await getLetteringSuggestions(SOCIETY_ID, ACCOUNT_ID);

    expect(r.data?.suggestions).toHaveLength(1);
    expect(r.data?.suggestions[0].lineIds[1]).toBe("c9");
  });
});

// ---------------------------------------------------------------------------
// A581 — révision : équilibre contrôlé par écriture
// ---------------------------------------------------------------------------
describe("A581 — révision d'une OD équilibrée", () => {
  it("OD 512000 / 101000 de 1 000 € : aucune alerte BALANCE_MISMATCH sur l'un ou l'autre compte", async () => {
    db.fiscalYear.findFirst.mockResolvedValue(FY as never);
    db.journalEntryLine.count.mockResolvedValue(0);
    db.journalEntry.findMany.mockResolvedValue([{ piece: "OD1" }] as never);
    // L'OD est équilibrée : la requête des écritures déséquilibrées ne la renvoie pas.
    db.$queryRaw.mockResolvedValue([] as never);
    for (const [code, debit, credit] of [["512000", 1000, 0], ["101000", 0, 1000]] as const) {
      db.accountingAccount.findFirst.mockResolvedValue({ id: code, code, label: code, sensNormal: null } as never);
      db.journalEntryLine.aggregate.mockResolvedValue({ _sum: { debit, credit } } as never);

      const alerts = await detectAccountAnomalies(SOCIETY_ID, code, FY.id);

      expect(alerts.find((alert) => alert.type === "BALANCE_MISMATCH")).toBeUndefined();
    }
  });

  it("écriture déséquilibrée touchant le compte : alerte critique citant la pièce", async () => {
    db.fiscalYear.findFirst.mockResolvedValue(FY as never);
    db.journalEntryLine.count.mockResolvedValue(0);
    db.accountingAccount.findFirst.mockResolvedValue({ id: "a", code: "512000", label: "Banque", sensNormal: null } as never);
    db.journalEntryLine.aggregate.mockResolvedValue({ _sum: { debit: 1000, credit: 0 } } as never);
    db.journalEntry.findMany.mockResolvedValue([{ piece: "OD7" }] as never);
    db.$queryRaw.mockResolvedValue([
      { accountId: "a", id: "od", piece: "OD7", entryDate: new Date("2026-03-01T10:00:00Z"), gapCents: 1000 },
    ] as never);

    const alerts = await detectAccountAnomalies(SOCIETY_ID, "a", FY.id);

    const mismatch = alerts.find((alert) => alert.type === "BALANCE_MISMATCH");
    expect(mismatch?.severity).toBe("CRITICAL");
    expect(mismatch?.message).toMatch(/OD7 du 01\/03\/2026 \(écart 10\.00 €\)/);
    const sql = sqlOf(db.$queryRaw.mock.calls[0][0]);
    expect(sql).toMatch(/GROUP BY je\."id"[\s\S]*HAVING/);
    expect(fragmentsOf(db.$queryRaw.mock.calls[0])).toMatch(/x\."accountId" =/);
  });

  it("révision de plusieurs comptes : écritures déséquilibrées calculées une seule fois pour l'exercice", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const ids = ["clh3x2z4k0010qh8g7z1y2v3a", "clh3x2z4k0011qh8g7z1y2v3b", "clh3x2z4k0012qh8g7z1y2v3c"];
    db.fiscalYear.findFirst.mockResolvedValue(FY as never);
    db.accountingAccount.findFirst.mockImplementation((async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      code: "512000",
      label: "Banque",
      sensNormal: null,
    })) as never);
    db.journalEntryLine.aggregate.mockResolvedValue({ _sum: { debit: 0, credit: 0 } } as never);
    db.journalEntryLine.count.mockResolvedValue(0);
    db.journalEntry.findMany.mockResolvedValue([] as never);
    db.$queryRaw.mockResolvedValue([
      { accountId: ids[1], id: "od", piece: "OD7", entryDate: new Date("2026-03-01T10:00:00Z"), gapCents: 1000 },
    ] as never);

    const result = await getAccountsAnomalyCounts(SOCIETY_ID, {
      fiscalYearId: "clh3x2z4k0001qh8g7z1y2v3u",
      accountIds: ids,
    });

    expect(result).toEqual({ success: true, data: { counts: { [ids[1]]: 1 } } });
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    expect(fragmentsOf(db.$queryRaw.mock.calls[0])).not.toMatch(/x\."accountId" =/);
  });
});
