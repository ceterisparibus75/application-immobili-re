/**
 * Parcours de sortie d'une immobilisation (décision du 16/12/2026) : prorata,
 * exercice décalé, avec et sans prix, concurrence simulée, anti-IDOR,
 * annulation, protection des écritures au journal, clôture.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { cancelFixedAssetDisposal, disposeFixedAsset } from "@/actions/fixed-asset-disposal";
import { buildLinearDepreciationSchedule, depreciationEntryDate, depreciationPeriodLabel } from "@/lib/fixed-assets";
import { buildFiscalYearCloseChecklist } from "@/actions/accounting-shared";
import { deleteJournalEntry, updateJournalEntry } from "@/actions/accounting-journal-entries";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const OTHER_SOCIETY = "clh3x2z4k0099qh8g7z1y2v3t";
const ASSET_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const A213 = "a213";
const A281 = "a281";
const A681 = "a681";

const db = prismaMock;
type Row = Record<string, unknown>;
type Line = { id: string; fixedAssetId: string; fiscalYear: number; amount: number; accumulatedAmount: number; netBookValue: number; status: string; journalEntryId: string | null };
type Entry = Row & { id: string; status: string; fiscalYearId: string; lines: Array<{ accountId: string; debit: number; credit: number }> };

const params = {
  depreciableBase: 12000,
  residualValue: 0,
  serviceStartDate: new Date("2026-01-01"),
  durationMonths: 120,
};

let asset: Row;
let lines: Line[];
let entries: Entry[];
let accounts: Array<{ id: string; code: string; isActive?: boolean }>;
/** Écritures des dotations déjà passées (hors écritures créées par la sortie). */
let ledger: Array<{ id: string; status: string; fiscalYearId: string }>;
let fy: { id: string; isClosed: boolean; startDate: Date; endDate: Date; year: number };
let txQueue: Promise<unknown>;

function rawSql(query: unknown): string {
  const q = query as { sql?: string; strings?: string[] } | string[] | null;
  if (Array.isArray(q)) return q.join("?");
  return q?.sql ?? q?.strings?.join("?") ?? "";
}

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Row[]).some((c) => matches(row, c));
    const value = row[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Row;
      if ("in" in c) return (c.in as unknown[]).includes(value);
      if ("notIn" in c) return !(c.notIn as unknown[]).includes(value);
      if ("not" in c) return value !== c.not;
      if ("gte" in c) return (value as number) >= (c.gte as number);
      return true;
    }
    return value === cond;
  });
}

const dispose = (extra: Row = {}) =>
  disposeFixedAsset(SOCIETY_ID, {
    fixedAssetId: ASSET_ID,
    disposalDate: new Date("2027-03-15"),
    reason: "SCRAP",
    ...extra,
  } as never);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-06-30T10:00:00Z"));
  mockAuthSession("COMPTABLE", SOCIETY_ID, { comptabilite: ["delete"] });
  lines = buildLinearDepreciationSchedule(params).map((line) => ({
    id: `l${line.fiscalYear}`,
    fixedAssetId: ASSET_ID,
    fiscalYear: line.fiscalYear,
    amount: line.amount,
    accumulatedAmount: line.accumulatedAmount,
    netBookValue: line.netBookValue,
    status: line.fiscalYear === 2026 ? "POSTED" : "PLANNED",
    journalEntryId: line.fiscalYear === 2026 ? "e2026" : null,
  }));
  asset = {
    id: ASSET_ID,
    societyId: SOCIETY_ID,
    name: "Toiture",
    status: "ACTIVE",
    acquisitionDate: new Date("2026-01-01"),
    ...params,
    assetAccountId: A213,
    depreciationAccountId: A281,
    expenseAccountId: A681,
    disposalDate: null,
    disposalDepreciationEntryId: null,
    disposalEntryId: null,
    disposalSaleEntryId: null,
  };
  entries = [];
  accounts = [{ id: "a675", code: "675000" }];
  ledger = [{ id: "e2026", status: "VALIDEE", fiscalYearId: "fy2026" }];
  fy = { id: "fy2027", isClosed: false, year: 2027, startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31") };
  txQueue = Promise.resolve();

  // Transactions sérialisées (verrous de ligne simulés) : la seconde
  // commence quand la première est terminée.
  db.$transaction.mockImplementation(((fn: (tx: typeof db) => Promise<unknown>) => {
    const run = txQueue.then(() => fn(db));
    txQueue = run.catch(() => undefined);
    return run;
  }) as never);
  db.fixedAsset.findFirst.mockImplementation((async ({ where, select }: { where: Row; select?: Row }) => {
    if (where.OR) {
      const hit = matches(asset, { OR: where.OR }) ? asset : null;
      return hit ? { name: asset.name } : null;
    }
    if (where.id !== asset.id || where.societyId !== asset.societyId) return null;
    return select?.depreciationLines ? { ...asset, depreciationLines: lines.map((l) => ({ ...l })) } : { ...asset };
  }) as never);
  db.fixedAsset.updateMany.mockImplementation((async ({ where, data }: { where: Row; data: Row }) => {
    if (!matches(asset, where)) return { count: 0 };
    Object.assign(asset, data);
    return { count: 1 };
  }) as never);
  db.fixedAsset.count.mockResolvedValue(0);
  db.fixedAssetDepreciationLine.findMany.mockImplementation((async ({ where }: { where?: Row } = {}) =>
    lines.filter((l) => matches(l as unknown as Row, where)).map((l) => ({ ...l }))) as never);
  db.fixedAssetDepreciationLine.updateMany.mockImplementation((async ({ where, data }: { where: Row; data: Row }) => {
    const hit = lines.filter((l) => matches(l as unknown as Row, where));
    hit.forEach((l) => Object.assign(l, data));
    return { count: hit.length };
  }) as never);
  db.fixedAssetDepreciationLine.update.mockImplementation((async ({ where, data }: { where: { id: string }; data: Row }) =>
    Object.assign(lines.find((l) => l.id === where.id)!, data)) as never);
  db.fixedAssetDepreciationLine.count.mockImplementation((async ({ where }: { where: Row }) =>
    lines.filter((l) => matches(l as unknown as Row, where)).length) as never);
  db.fixedAssetDepreciationLine.findFirst.mockImplementation((async ({ where }: { where: Row }) => {
    const line = lines.find((l) => l.journalEntryId && l.journalEntryId === where.journalEntryId);
    if (!line) return null;
    const fixedAssetWhere = where.fixedAsset as { disposalDate?: unknown } | undefined;
    if (fixedAssetWhere?.disposalDate && !asset.disposalDate) return null;
    return { fixedAsset: { name: asset.name } };
  }) as never);
  db.fiscalYear.findFirst.mockImplementation((async () => fy) as never);
  db.accountingAccount.findMany.mockImplementation((async ({ where }: { where: { code?: { startsWith: string }; isActive?: boolean } }) =>
    accounts.filter(
      (a) => (!where.code || a.code.startsWith(where.code.startsWith)) && (where.isActive !== true || a.isActive !== false)
    )) as never);
  db.accountingAccount.createMany.mockImplementation((async ({ data }: { data: Array<{ code: string }> }) => {
    let count = 0;
    for (const row of data) {
      if (accounts.some((a) => a.code === row.code)) continue;
      accounts.push({ id: `a${row.code.slice(0, 3)}`, code: row.code, isActive: true });
      count += 1;
    }
    return { count };
  }) as never);
  db.accountingAccount.findUnique.mockImplementation((async ({ where }: { where: { societyId_code: { code: string } } }) => {
    const hit = accounts.find((a) => a.code === where.societyId_code.code);
    return hit ? { id: hit.id, isActive: hit.isActive !== false } : null;
  }) as never);
  db.journalEntry.create.mockImplementation((async ({ data }: { data: Row & { lines: { create: Entry["lines"] } } }) => {
    const entry = { ...data, id: `je${entries.length + 1}`, lines: data.lines.create } as Entry;
    entries.push(entry);
    return { id: entry.id };
  }) as never);
  db.journalEntry.findMany.mockImplementation((async ({ where }: { where: { id: { in: string[] } } }) => [
    ...entries
      .filter((e) => where.id.in.includes(e.id))
      .map((e) => ({ ...e, piece: e.piece, isValidated: false, fiscalYear: { isClosed: false } })),
    ...ledger
      .filter((e) => where.id.in.includes(e.id) && !entries.some((x) => x.id === e.id))
      .map((e) => ({ ...e, piece: null, isValidated: e.status !== "BROUILLON", fiscalYear: { isClosed: false } })),
  ]) as never);
  db.journalEntry.findFirst.mockImplementation((async ({ where }: { where: { id: string } }) => {
    const entry = entries.find((e) => e.id === where.id);
    return entry ? { ...entry, fiscalYear: fy } : null;
  }) as never);
  db.journalEntry.deleteMany.mockImplementation((async ({ where }: { where: { id: string | { in: string[] }; status: string } }) => {
    const ids = typeof where.id === "string" ? [where.id] : where.id.in;
    const before = entries.length;
    entries = entries.filter((e) => !(ids.includes(e.id) && e.status === where.status));
    return { count: before - entries.length };
  }) as never);
  db.journalEntryLine.findMany.mockResolvedValue([]);
  db.$queryRaw.mockImplementation((async (query: unknown) => {
    const sql = rawSql(query);
    if (sql.includes('FROM "FiscalYear"')) return [{ isClosed: fy.isClosed }];
    if (sql.includes('FROM "FixedAsset"')) {
      return asset.societyId === SOCIETY_ID ? [{ status: asset.status, disposalDate: asset.disposalDate }] : [];
    }
    if (sql.includes('FROM "JournalEntry"')) return entries.map((e) => ({ id: e.id, status: e.status }));
    return [];
  }) as never);
});

afterEach(() => {
  vi.useRealTimers();
});

function entryLines(entry: Entry | undefined) {
  return entry?.lines.map((l) => [l.accountId, l.debit, l.credit]);
}

describe("disposeFixedAsset — calcul et écritures", () => {
  it("mise au rebut sans prix le 15/03/2027 : dotation au prorata puis sortie, sans produit de cession", async () => {
    const result = await dispose();
    expect(result).toEqual({ success: true, data: { journalEntryIds: ["je1", "je2"] } });

    const [dotation, sortie] = entries;
    expect(dotation).toMatchObject({ fiscalYearId: "fy2027", status: "BROUILLON", journalType: "OD" });
    expect((dotation.entryDate as Date).toISOString()).toBe("2027-03-15T00:00:00.000Z");
    expect(entryLines(dotation)).toEqual([
      [A681, 248.39, 0],
      [A281, 0, 248.39],
    ]);
    expect(entryLines(sortie)).toEqual([
      [A281, 1448.39, 0],
      ["a675", 10551.61, 0],
      [A213, 0, 12000],
    ]);
    expect(entries).toHaveLength(2);

    expect(lines.find((l) => l.fiscalYear === 2027)).toMatchObject({
      amount: 248.39,
      accumulatedAmount: 1448.39,
      netBookValue: 10551.61,
      status: "POSTED",
      journalEntryId: "je1",
    });
    expect(lines.filter((l) => l.fiscalYear > 2027).every((l) => l.status === "SKIPPED")).toBe(true);
    expect(asset).toMatchObject({
      status: "DISPOSED",
      disposalReason: "SCRAP",
      disposalPrice: null,
      disposalDepreciationEntryId: "je1",
      disposalEntryId: "je2",
      disposalSaleEntryId: null,
    });
    expect((asset.disposalDate as Date).toISOString()).toBe("2027-03-15T00:00:00.000Z");
    // Registre = comptabilité : cumul des dotations comptabilisées = débit du 28.
    const postedCents = lines.filter((l) => l.status === "POSTED").reduce((n, l) => n + Math.round(l.amount * 100), 0);
    expect(postedCents).toBe(144839);
  });

  it("vente avec prix : produit de cession 462 / 775 (comptes créés s'ils manquent)", async () => {
    const result = await dispose({ reason: "SALE", salePrice: 11000, comment: "Vente à un voisin" });
    expect(result.success).toBe(true);
    expect(entries).toHaveLength(3);
    expect(entryLines(entries[2])).toEqual([
      ["a462", 11000, 0],
      ["a775", 0, 11000],
    ]);
    expect(db.accountingAccount.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ code: "462000", type: "4" })],
      skipDuplicates: true,
    });
    expect(db.accountingAccount.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ code: "775000", type: "7" })],
      skipDuplicates: true,
    });
    expect(db.accountingAccount.upsert).not.toHaveBeenCalled();
    expect(asset).toMatchObject({ disposalPrice: 11000, disposalSaleEntryId: "je3", disposalComment: "Vente à un voisin" });
  });

  it("reprend un compte 775 existant du plan comptable", async () => {
    accounts.push({ id: "mon775", code: "775200" }, { id: "mon462", code: "462" });
    expect((await dispose({ reason: "SALE", salePrice: 5000 })).success).toBe(true);
    expect(entryLines(entries[2])).toEqual([
      ["mon462", 5000, 0],
      ["mon775", 0, 5000],
    ]);
    expect(db.accountingAccount.createMany).not.toHaveBeenCalled();
  });

  it("exercice décalé (01/07/2026 – 30/06/2027) : sortie du 31/05/2027 dans cet exercice, 5 mois de 2027", async () => {
    fy = { id: "juillet", isClosed: false, year: 2027, startDate: new Date("2026-07-01"), endDate: new Date("2027-06-30") };
    expect((await dispose({ disposalDate: new Date("2027-05-31") })).success).toBe(true);
    expect(entries.every((e) => e.fiscalYearId === "juillet")).toBe(true);
    expect(entryLines(entries[0])).toEqual([
      [A681, 500, 0],
      [A281, 0, 500],
    ]);
    expect(entryLines(entries[1])?.[0]).toEqual([A281, 1700, 0]);
  });

  it("refuse une date dans un exercice clôturé, sans rien créer", async () => {
    fy.isClosed = true;
    const result = await dispose();
    expect(result.success).toBe(false);
    expect(result.error).toContain("exercice clôturé");
    expect(db.journalEntry.create).not.toHaveBeenCalled();
    expect(asset.status).toBe("ACTIVE");
  });

  it("refuse une date postérieure à aujourd'hui et une dotation antérieure non comptabilisée", async () => {
    expect((await dispose({ disposalDate: new Date("2027-07-01") })).error).toContain("postérieure à aujourd'hui");
    lines[0].status = "PLANNED";
    lines[0].journalEntryId = null;
    expect((await dispose()).error).toContain("Générez d'abord la dotation 2026");
    expect(db.journalEntry.create).not.toHaveBeenCalled();
  });

  it("ordre des verrous : exercice, dotations, immobilisation (FOR NO KEY UPDATE), puis écritures", async () => {
    expect((await dispose()).success).toBe(true);
    const calls = db.$queryRaw.mock.calls.map((call) => rawSql(call[0]));
    const order = db.$queryRaw.mock.invocationCallOrder;
    const fyLock = order[calls.findIndex((sql) => sql.includes('FROM "FiscalYear"') && sql.includes("FOR SHARE"))];
    const linesLock = order[calls.findIndex((sql) => sql.includes('FROM "FixedAssetDepreciationLine"') && sql.includes("FOR UPDATE"))];
    const assetSql = calls.find((sql) => sql.includes('"disposalDate" FROM "FixedAsset"'));
    expect(assetSql).toContain("FOR NO KEY UPDATE");
    expect(assetSql).not.toMatch(/FOR UPDATE/);
    const assetLock = order[calls.findIndex((sql) => sql.includes('"disposalDate" FROM "FixedAsset"'))];
    expect(fyLock).toBeLessThan(linesLock);
    expect(linesLock).toBeLessThan(assetLock);
    expect(assetLock).toBeLessThan(db.journalEntry.create.mock.invocationCallOrder[0]);
    expect(calls.some((sql) => sql.includes('"Society"'))).toBe(false);
  });
});

describe("disposeFixedAsset — concurrence et accès", () => {
  it("deux sorties simultanées : la seconde attend le verrou, voit l'actif sorti et est refusée", async () => {
    const [first, second] = await Promise.all([dispose(), dispose({ reason: "SALE", salePrice: 9000 })]);
    const results = [first, second];
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => !r.success)?.error).toContain("déjà sortie du patrimoine");
    // Une seule série d'écritures (rebut : dotation + sortie).
    expect(entries).toHaveLength(2);
    expect(asset.disposalReason).toBe("SCRAP");
  });

  it("écriture conditionnelle : si l'actif a changé sous le verrou, la sortie est refusée", async () => {
    db.fixedAsset.updateMany.mockResolvedValueOnce({ count: 0 } as never);
    const result = await dispose();
    expect(result.success).toBe(false);
    expect(result.error).toContain("déjà sortie du patrimoine");
  });

  it("anti-IDOR : l'immobilisation d'une autre société est introuvable, rien n'est écrit", async () => {
    asset.societyId = OTHER_SOCIETY;
    const result = await dispose();
    expect(result).toEqual({ success: false, error: "Immobilisation introuvable" });
    expect(db.fixedAsset.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ASSET_ID, societyId: SOCIETY_ID } })
    );
    expect(db.$transaction).not.toHaveBeenCalled();
    expect((await cancelFixedAssetDisposal(SOCIETY_ID, { fixedAssetId: ASSET_ID })).error).toBe("Immobilisation introuvable");
  });

  it("rôle LECTURE refusé (COMPTABLE requis)", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const result = await dispose();
    expect(result.success).toBe(false);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("cancelFixedAssetDisposal", () => {
  it("brouillons : écritures supprimées, plan d'origine rétabli, immobilisation en service", async () => {
    expect((await dispose({ reason: "SALE", salePrice: 11000 })).success).toBe(true);
    const result = await cancelFixedAssetDisposal(SOCIETY_ID, { fixedAssetId: ASSET_ID });
    expect(result).toEqual({ success: true });
    expect(entries).toHaveLength(0);
    expect(asset).toMatchObject({ status: "ACTIVE", disposalDate: null, disposalEntryId: null, disposalSaleEntryId: null });
    const original = buildLinearDepreciationSchedule(params);
    for (const line of lines) {
      const plan = original.find((l) => l.fiscalYear === line.fiscalYear)!;
      expect(line.amount).toBe(plan.amount);
      expect(line.status).toBe(line.fiscalYear === 2026 ? "POSTED" : "PLANNED");
    }
    expect(lines[0].journalEntryId).toBe("e2026");
  });

  it("refuse l'annulation quand une écriture de la sortie est validée", async () => {
    expect((await dispose()).success).toBe(true);
    entries[1].status = "VALIDEE";
    const result = await cancelFixedAssetDisposal(SOCIETY_ID, { fixedAssetId: ASSET_ID });
    expect(result.success).toBe(false);
    expect(result.error).toContain("La sortie ne peut plus être annulée");
    expect(asset.status).toBe("DISPOSED");
    expect(entries).toHaveLength(2);
  });

  it("refuse l'annulation quand la créance de cession est lettrée", async () => {
    expect((await dispose({ reason: "SALE", salePrice: 11000 })).success).toBe(true);
    db.journalEntryLine.findMany.mockResolvedValue([{ letteringCode: "AA", lettrage: null }] as never);
    const result = await cancelFixedAssetDisposal(SOCIETY_ID, { fixedAssetId: ASSET_ID });
    expect(result.success).toBe(false);
    expect(result.error).toContain("Délettrez d'abord la créance de cession");
    expect(asset.status).toBe("DISPOSED");
  });

  it("sans sortie enregistrée par l'application : rien à annuler", async () => {
    asset.status = "DISPOSED";
    const result = await cancelFixedAssetDisposal(SOCIETY_ID, { fixedAssetId: ASSET_ID });
    expect(result.error).toContain("rien à annuler");
  });
});

describe("écritures de sortie protégées au journal", () => {
  it("ni suppression ni modification au journal : annulation depuis la fiche", async () => {
    expect((await dispose()).success).toBe(true);
    const removal = await deleteJournalEntry(SOCIETY_ID, "je2");
    expect(removal.success).toBe(false);
    expect(removal.error).toContain("fait partie de la sortie de l'immobilisation « Toiture »");
    expect(entries).toHaveLength(2);

    db.accountingAccount.findMany.mockResolvedValue([{ id: A281 }, { id: A213 }] as never);
    const edit = await updateJournalEntry(SOCIETY_ID, "je2", {
      journalType: "OD",
      entryDate: "2027-03-15",
      label: "Sortie corrigée",
      lines: [
        { accountId: A281, debit: 100, credit: 0 },
        { accountId: A213, debit: 0, credit: 100 },
      ],
    });
    expect(edit.success).toBe(false);
  });

  it("la dotation 2026 d'un actif sorti par l'application ne se supprime plus (son cumul est dans la sortie)", async () => {
    entries.push({ id: "e2026", status: "BROUILLON", fiscalYearId: "fy2026", lines: [] });
    expect((await dispose()).success).toBe(true);
    const removal = await deleteJournalEntry(SOCIETY_ID, "e2026");
    expect(removal.success).toBe(false);
    expect(removal.error).toContain("Annulez la sortie depuis la fiche");
    expect(lines[0]).toMatchObject({ status: "POSTED", journalEntryId: "e2026" });
  });
});

describe("clôture après une sortie enregistrée par l'application", () => {
  it("aucun avertissement « à régulariser » : la dotation jusqu'à la sortie est comptabilisée", async () => {
    expect((await dispose()).success).toBe(true);
    db.journalEntry.count.mockResolvedValue(0);
    db.journalEntry.findMany.mockResolvedValue([]);
    db.journalEntryLine.count.mockResolvedValue(0);
    db.fixedAsset.count.mockResolvedValue(1);
    // Comptages réels sur les dotations simulées (filtre de période ignoré).
    db.fixedAssetDepreciationLine.count.mockImplementation((async ({ where }: { where: Row & { fixedAsset: { status: Row } } }) => {
      const statusFilter = where.fixedAsset.status as { in?: string[]; notIn?: string[] };
      const assetStatus = asset.status as string;
      if (statusFilter.in && !statusFilter.in.includes(assetStatus)) return 0;
      if (statusFilter.notIn && statusFilter.notIn.includes(assetStatus)) return 0;
      const { fixedAsset: _ignored, periodEnd: _period, ...lineWhere } = where;
      void _ignored;
      void _period;
      return lines.filter((l) => matches(l as unknown as Row, lineWhere as Row)).length;
    }) as never);
    db.fixedAssetDepreciationLine.findMany.mockResolvedValue([]);
    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy.id, db);
    const check = checklist?.checks.find((c) => c.key === "depreciation");
    expect(check?.status).toBe("PASS");
    expect(check?.detail).not.toContain("à régulariser");
    expect(check?.detail).toContain("1 sortie(s) d'immobilisation enregistrée(s) dans l'application");
  });
});

describe("relecture A363 — verrous des dotations déjà passées, comptes, messages", () => {
  it("ordre canonique : exercices FOR SHARE (triés, dont celui de la dotation 2026), écritures des dotations FOR UPDATE (triées), dotations, immobilisation", async () => {
    expect((await dispose()).success).toBe(true);
    const calls = db.$queryRaw.mock.calls.map((call) => rawSql(call[0]));
    const order = db.$queryRaw.mock.invocationCallOrder;
    const fyLocks = calls
      .map((sql, i) => ({ sql, i }))
      .filter(({ sql }) => sql.includes('FROM "FiscalYear"') && sql.includes("FOR SHARE"));
    // Exercice de la dotation 2026 (écriture existante) et exercice de la sortie, triés par id.
    expect(fyLocks.map(({ i }) => db.$queryRaw.mock.calls[i][1])).toEqual(["fy2026", "fy2027"]);
    const entryLockIndex = calls.findIndex((sql) => sql.includes('FROM "JournalEntry"') && sql.includes("FOR UPDATE"));
    expect(entryLockIndex).toBeGreaterThanOrEqual(0);
    expect(calls[entryLockIndex]).toContain('ORDER BY "id"');
    const linesLock = order[calls.findIndex((sql) => sql.includes('FROM "FixedAssetDepreciationLine"') && sql.includes("FOR UPDATE"))];
    expect(order[fyLocks[fyLocks.length - 1].i]).toBeLessThan(order[entryLockIndex]);
    expect(order[entryLockIndex]).toBeLessThan(linesLock);
  });

  it("suppression de la dotation 2026 au journal avant la sortie : la sortie, qui attendait, voit la dotation à comptabiliser et refuse", async () => {
    ledger = [];
    entries.push({ id: "e2026", status: "BROUILLON", fiscalYearId: "fy2026", lines: [] });
    const [removal, disposal] = await Promise.all([deleteJournalEntry(SOCIETY_ID, "e2026"), dispose()]);
    expect(removal.success).toBe(true);
    expect(disposal.success).toBe(false);
    expect(disposal.error).toContain("Générez d'abord la dotation 2026");
    expect(asset.status).toBe("ACTIVE");
    expect(lines[0]).toMatchObject({ status: "PLANNED", journalEntryId: null });
  });

  it("une dotation comptabilisée dont l'écriture n'a pas été verrouillée (apparue entre-temps) fait recommencer", async () => {
    ledger = [];
    const result = await dispose();
    expect(result.success).toBe(false);
    expect(result.error).toContain("a changé entre-temps");
    expect(db.journalEntry.create).not.toHaveBeenCalled();
  });

  it("dotation de l'année déjà VALIDÉE au-delà du prorata : le message ne propose plus de supprimer un brouillon", async () => {
    lines[1].status = "POSTED";
    lines[1].journalEntryId = "e2027";
    ledger.push({ id: "e2027", status: "VALIDEE", fiscalYearId: "fy2027" });
    const result = await dispose();
    expect(result.success).toBe(false);
    expect(result.error).toContain("validée et ne se supprime plus");
    expect(result.error).not.toContain("supprimez son brouillon");
  });

  it("dotation de l'année en BROUILLON au-delà du prorata : supprimer le brouillon puis enregistrer la sortie", async () => {
    lines[1].status = "POSTED";
    lines[1].journalEntryId = "e2027";
    ledger.push({ id: "e2027", status: "BROUILLON", fiscalYearId: "fy2027" });
    const result = await dispose();
    expect(result.error).toContain("supprimez son brouillon depuis le journal");
  });

  it("comptes 462 / 775 créés dans la transaction, après les verrous", async () => {
    expect((await dispose({ reason: "SALE", salePrice: 1000 })).success).toBe(true);
    const calls = db.$queryRaw.mock.calls.map((call) => rawSql(call[0]));
    const assetLock = db.$queryRaw.mock.invocationCallOrder[calls.findIndex((sql) => sql.includes('"disposalDate" FROM "FixedAsset"'))];
    expect(db.$transaction.mock.invocationCallOrder[0]).toBeLessThan(db.accountingAccount.createMany.mock.invocationCallOrder[0]);
    expect(assetLock).toBeLessThan(db.accountingAccount.createMany.mock.invocationCallOrder[0]);
  });

  it("compte 675000 désactivé : pas de réactivation silencieuse, la sortie est refusée avec un message", async () => {
    accounts = [{ id: "a675", code: "675000", isActive: false }];
    const result = await dispose();
    expect(result.success).toBe(false);
    expect(result.error).toContain("Le compte 675000");
    expect(result.error).toContain("est désactivé");
    expect(accounts[0].isActive).toBe(false);
    expect(db.accountingAccount.upsert).not.toHaveBeenCalled();
    expect(db.journalEntry.create).not.toHaveBeenCalled();
  });
});

describe("audit A556 — période de la dotation ramenée au prorata", () => {
  function withPeriods() {
    const schedule = buildLinearDepreciationSchedule(params);
    lines.forEach((line, i) =>
      Object.assign(line, { periodStart: schedule[i].periodStart, periodEnd: schedule[i].periodEnd })
    );
    return schedule;
  }

  it("sortie le 15/03/2027 : la dotation 2027 finit le 15/03/2027 (jour civil), affichée « 01/01/2027 – 15/03/2027 »", async () => {
    withPeriods();
    expect((await dispose()).success).toBe(true);
    const line = lines.find((l) => l.fiscalYear === 2027) as Line & { periodStart: Date; periodEnd: Date };
    expect(line.amount).toBe(248.39);
    expect(depreciationEntryDate(line.periodEnd).toISOString().slice(0, 10)).toBe("2027-03-15");
    expect(depreciationPeriodLabel(line)).toBe("01/01/2027 – 15/03/2027");
  });

  it("annulation : la fin de période d'origine (31/12/2027) est rétablie", async () => {
    const schedule = withPeriods();
    expect((await dispose()).success).toBe(true);
    expect((await cancelFixedAssetDisposal(SOCIETY_ID, { fixedAssetId: ASSET_ID })).success).toBe(true);
    const line = lines.find((l) => l.fiscalYear === 2027) as Line & { periodEnd: Date };
    expect(line.periodEnd.toISOString()).toBe(schedule[1].periodEnd.toISOString());
    expect(depreciationPeriodLabel(line as never)).toBe("01/01/2027 – 31/12/2027");
  });
});
