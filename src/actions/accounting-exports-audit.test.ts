// Scénarios de l'audit Codex du 17/12/2026 sur le grand livre, le FEC et les
// dates d'exercice (anomalies A15 à A19). Processus en UTC, comme en production.
import { afterAll, beforeAll, describe, expect, it, vi, type Mock } from "vitest";

const previousTz = process.env.TZ;
process.env.TZ = "UTC";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/fec-export", async (importOriginal) => await importOriginal());

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { getGrandLivre } from "./accounting";
import { generateFec } from "@/lib/fec-export";
import { resolveOpenFiscalYearIdForDate } from "@/lib/accounting-period";
import { isDateInFiscalYear } from "@/lib/accounting-dates";
import {
  fetchAllGrandLivreRows,
  formatGrandLivreDate,
  GrandLivreExportIncompleteError,
  grandLivreRowsToAccountingText,
  grandLivreRowsToDelimited,
  type GrandLivreExportRow,
} from "@/lib/grand-livre-export";

beforeAll(() => {
  process.env.TZ = "UTC";
});
afterAll(() => {
  process.env.TZ = previousTz;
});

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";

// ─── Base simulée du grand livre : 1 200 mouvements de 1 € au débit ─────────

type FakeLine = {
  id: string;
  accountId: string;
  debit: number;
  credit: number;
  label: string;
  lettrage: null;
  letteringCode: null;
  account: { code: string; label: string };
  journalEntry: { entryDate: Date; piece: string; journalType: string; label: string; status: string };
};

function buildLedger(count: number): FakeLine[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `l${String(i + 1).padStart(5, "0")}`,
    accountId: "acc-512",
    debit: 1,
    credit: 0,
    label: `Mouvement ${i + 1}`,
    lettrage: null,
    letteringCode: null,
    account: { code: "512000", label: "Banque" },
    // 10 mouvements par jour : plusieurs lignes partagent la même date.
    journalEntry: {
      entryDate: new Date(Date.UTC(2026, 0, 1 + Math.floor(i / 10))),
      piece: `P${i + 1}`,
      journalType: "BQUE",
      label: "Mouvement",
      status: "VALIDE",
    },
  }));
}

type PriorCondition = {
  OR: Array<{ journalEntry: { entryDate: Date | { lt: Date } }; id?: { lt: string } }>;
};

/** findMany / count / groupBy simulés sur la base (ordre date puis id). */
function mockLedger(ledger: FakeLine[], serverCap = 1000) {
  prismaMock.journalEntryLine.findMany.mockImplementation((async (args: { skip?: number; take?: number }) => {
    const skip = args.skip ?? 0;
    const take = Math.min(args.take ?? ledger.length, serverCap);
    return ledger.slice(skip, skip + take);
  }) as never);
  prismaMock.journalEntryLine.count.mockResolvedValue(ledger.length as never);
  (prismaMock.journalEntryLine.groupBy as unknown as Mock).mockImplementation((async (args: {
    where: { AND: [unknown, { accountId: { in: string[] } }, PriorCondition] };
  }) => {
    const [, accountFilter, prior] = args.where.AND;
    const before = ledger.filter((line) =>
      accountFilter.accountId.in.includes(line.accountId) &&
      prior.OR.some((cond) => {
        const date = line.journalEntry.entryDate.getTime();
        const bound = cond.journalEntry.entryDate;
        if (bound instanceof Date) {
          return date === bound.getTime() && cond.id !== undefined && line.id < cond.id.lt;
        }
        return date < bound.lt.getTime();
      })
    );
    const byAccount = new Map<string, { debit: number; credit: number }>();
    for (const line of before) {
      const sum = byAccount.get(line.accountId) ?? { debit: 0, credit: 0 };
      sum.debit += line.debit;
      sum.credit += line.credit;
      byAccount.set(line.accountId, sum);
    }
    return [...byAccount].map(([accountId, sum]) => ({ accountId, _sum: sum }));
  }) as never);
}

describe("A15 — export du grand livre exhaustif", () => {
  it("récupère les 1 200 lignes malgré le plafond serveur de 1 000 par page", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    const ledger = buildLedger(1200);
    mockLedger(ledger);

    const rows = await fetchAllGrandLivreRows(async (page, pageSize) => {
      const res = await getGrandLivre(SOCIETY_ID, { page, pageSize });
      if (!res.success || !res.data) throw new Error(res.error);
      return res.data;
    });

    expect(rows).toHaveLength(1200);
    expect(new Set(rows.map((row) => row.id)).size).toBe(1200);
    // Solde cumulé continu sur toutes les pages de l'export.
    expect(rows[rows.length - 1].solde).toBe(1200);
  });

  it("échoue explicitement plutôt que de livrer un export tronqué", async () => {
    // Le total annoncé (1 200) dépasse ce que le serveur rend au total.
    const fetchPage = async (page: number) => ({
      data: page === 1 ? Array.from({ length: 1000 }, (_, i) => i) : [],
      total: 1200,
    });
    await expect(fetchAllGrandLivreRows(fetchPage)).rejects.toBeInstanceOf(GrandLivreExportIncompleteError);
    await expect(fetchAllGrandLivreRows(fetchPage)).rejects.toThrow(/1\s000 ligne\(s\) récupérée\(s\) sur 1\s200/);
  });
});

describe("A16 — solde cumulé continu d'une page à l'autre", () => {
  it("la fin de la page 2 (100 lignes par page) affiche 200 € et non 100 €", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    mockLedger(buildLedger(1200));

    const res = await getGrandLivre(SOCIETY_ID, { page: 2, pageSize: 100 });

    expect(res.success).toBe(true);
    const rows = res.data!.data;
    expect(rows[0].solde).toBe(101);
    expect(rows[rows.length - 1].solde).toBe(200);
    // Agrégat côté serveur, borné aux comptes de la page.
    expect(prismaMock.journalEntryLine.groupBy).toHaveBeenCalledTimes(1);
  });

  it("n'interroge pas la base pour la première page (solde d'ouverture nul)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    mockLedger(buildLedger(150));

    const res = await getGrandLivre(SOCIETY_ID, { page: 1, pageSize: 100 });

    expect(res.data!.data[99].solde).toBe(100);
    expect(prismaMock.journalEntryLine.groupBy).not.toHaveBeenCalled();
  });
});

// ─── FEC : base simulée filtrée sur entryDate ───────────────────────────────

type FakeEntry = ReturnType<typeof makeEntry>;

function makeEntry(id: string, entryDate: Date, fecEcritureNum: string | null = null) {
  return {
    id,
    societyId: SOCIETY_ID,
    journalType: "VT",
    entryDate,
    piece: `PIECE-${id}`,
    label: "Loyer",
    reference: null,
    isValidated: true,
    validatedAt: null,
    createdAt: entryDate,
    fecEcritureNum,
    bankTransaction: null,
    lines: [
      { id: `${id}-d`, debit: 100, credit: 0, label: "Loyer", letteringCode: null, lettrage: null, letteredAt: null, auxiliaryProprietaire: null, account: { code: "411000", label: "Clients" } },
      { id: `${id}-c`, debit: 0, credit: 100, label: "Loyer", letteringCode: null, lettrage: null, letteredAt: null, auxiliaryProprietaire: null, account: { code: "706000", label: "Loyers" } },
    ],
  };
}

type DateFilter = { gte?: Date; gt?: Date; lte?: Date; lt?: Date };

function matchesDate(date: Date, filter: DateFilter | undefined): boolean {
  if (!filter) return true;
  const t = date.getTime();
  if (filter.gte && t < filter.gte.getTime()) return false;
  if (filter.gt && t <= filter.gt.getTime()) return false;
  if (filter.lte && t > filter.lte.getTime()) return false;
  if (filter.lt && t >= filter.lt.getTime()) return false;
  return true;
}

function mockFecEntries(entries: FakeEntry[]) {
  prismaMock.society.findUnique.mockResolvedValue({ siret: "12345678900012" } as never);
  prismaMock.journalEntry.findMany.mockImplementation((async (args: { where: { entryDate?: DateFilter } }) =>
    entries.filter((entry) => matchesDate(entry.entryDate, args.where.entryDate))) as never);
}

function fecRows(content: string): string[][] {
  return content.split("\r\n").slice(1).map((row) => row.split("\t"));
}

describe("A17 — journée de clôture incluse en entier", () => {
  // Exercice 2026 saisi du 01/01 au 31/12 : bornes enregistrées à minuit.
  const fiscalYear2026 = {
    year: 2026,
    startDate: new Date("2026-01-01T00:00:00.000Z"),
    endDate: new Date("2026-12-31T00:00:00.000Z"),
  };
  const entries = [
    makeEntry("e1", new Date("2026-06-15T10:00:00.000Z")),
    makeEntry("e2", new Date("2026-12-31T12:00:00.000Z")), // 31/12 à midi
  ];

  it("le FEC « exercice 2026 » retient les mêmes 2 écritures que le FEC « année 2026 »", async () => {
    mockFecEntries(entries);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(fiscalYear2026 as never);

    const byYear = await generateFec(SOCIETY_ID, { year: 2026 });
    const byFiscalYear = await generateFec(SOCIETY_ID, { fiscalYearId: "fy-2026" });

    expect(byYear.stats.totalEntries).toBe(2);
    expect(byFiscalYear.stats.totalEntries).toBe(2);
  });

  it("une écriture du 01/01/2027 à 00:30, heure de Paris, reste hors de l'année 2026", async () => {
    mockFecEntries([...entries, makeEntry("e3", new Date("2026-12-31T23:30:00.000Z"))]);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(fiscalYear2026 as never);

    expect((await generateFec(SOCIETY_ID, { year: 2026 })).stats.totalEntries).toBe(2);
    // Export d'un exercice : écritures rattachées à l'exercice (fiscalYearId,
    // relecture A3) ; une écriture rattachée mais datée du 01/01/2027 à Paris
    // est signalée en erreur (l'export est bloqué).
    const byFiscalYear = await generateFec(SOCIETY_ID, { fiscalYearId: "fy-2026" });
    expect(prismaMock.journalEntry.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ fiscalYearId: "fy-2026" }) })
    );
    expect(byFiscalYear.anomalies.filter((a) => a.severity === "error").map((a) => a.entryId)).toEqual(["e3"]);
    expect(byFiscalYear.anomalies.find((a) => a.entryId === "e3")?.message).toMatch(/datee du 20270101, hors de l'exercice 2026/);
  });

  it("une écriture du 31/12 à midi est rattachée à l'exercice qui se clôt le 31/12", async () => {
    prismaMock.fiscalYear.findFirst.mockImplementation((async (args: {
      where: { startDate: DateFilter; endDate: DateFilter };
    }) =>
      matchesDate(fiscalYear2026.startDate, args.where.startDate) &&
      matchesDate(fiscalYear2026.endDate, args.where.endDate)
        ? { id: "fy-2026", isClosed: false }
        : null) as never);

    const id = await resolveOpenFiscalYearIdForDate(prismaMock, SOCIETY_ID, new Date("2026-12-31T12:00:00.000Z"));

    expect(id).toBe("fy-2026");
    expect(isDateInFiscalYear(new Date("2026-12-31T12:00:00.000Z"), fiscalYear2026)).toBe(true);
    expect(isDateInFiscalYear(new Date("2026-12-31T23:30:00.000Z"), fiscalYear2026)).toBe(false);
  });
});

describe("A18 — numéros d'écriture FEC uniques", () => {
  it("le compteur provisoire part après le plus grand numéro existant", async () => {
    mockFecEntries([
      makeEntry("e1", new Date("2026-01-10T00:00:00.000Z"), "00000001"),
      makeEntry("e2", new Date("2026-01-11T00:00:00.000Z")),
      makeEntry("e3", new Date("2026-01-12T00:00:00.000Z")),
    ]);

    const result = await generateFec(SOCIETY_ID, { year: 2026 });

    const nums = [...new Set(fecRows(result.content).map((cols) => cols[2]))];
    expect(nums).toEqual(["00000001", "00000002", "00000003"]);
    expect(result.numberingMode).toBe("provisional");
    expect(result.anomalies.filter((a) => a.severity === "error")).toHaveLength(0);
  });

  it("signale en erreur un numéro persisté attribué à deux écritures", async () => {
    mockFecEntries([
      makeEntry("e1", new Date("2026-01-10T00:00:00.000Z"), "00000001"),
      makeEntry("e2", new Date("2026-01-11T00:00:00.000Z"), "00000001"),
    ]);

    const result = await generateFec(SOCIETY_ID);

    expect(result.anomalies).toContainEqual(
      expect.objectContaining({ entryId: "e2", severity: "error", message: expect.stringContaining("00000001") })
    );
  });
});

describe("A19 — même date comptable dans le FEC et le grand livre", () => {
  // 01/04/2026 à 00:00, heure de Paris (UTC+2) = 31/03/2026 22:00 UTC.
  const parisMidnight = new Date("2026-03-31T22:00:00.000Z");

  it("le FEC affiche 20260401, comme le grand livre affiche 01/04/2026", async () => {
    mockFecEntries([makeEntry("e1", parisMidnight)]);

    const result = await generateFec(SOCIETY_ID);
    const [cols] = fecRows(result.content);

    expect(cols[3]).toBe("20260401"); // EcritureDate
    expect(cols[9]).toBe("20260401"); // PieceDate
    expect(formatGrandLivreDate(parisMidnight)).toBe("01/04/2026");
  });

  it("les exports CSV et TXT du grand livre portent le même jour", () => {
    const row: GrandLivreExportRow = {
      id: "l1",
      accountCode: "512000",
      accountLabel: "Banque",
      date: parisMidnight.toISOString(),
      piece: "P1",
      journalType: "BQUE",
      label: "Virement",
      debit: 1,
      credit: 0,
      solde: 1,
      lettrage: null,
      status: "VALIDE",
    };

    expect(grandLivreRowsToDelimited([row]).split("\r\n")[1]).toContain(";01/04/2026;");
    const txt = grandLivreRowsToAccountingText([row]).split("\r\n")[1];
    expect(txt).toContain("01/04/2026");
    // Colonnes Année / Mois / Jour : 2026, 4, 1 (et non 2026, 3, 31).
    expect(txt).toMatch(/2026\s+4\s+1\s+E/);
  });
});
