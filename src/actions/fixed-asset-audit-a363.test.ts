/**
 * Audit externe du 16/12/2026, constats A363 à A366 (immobilisations).
 * Scénarios de l'audit (actif.test.ts) inversés : le défaut ne se produit plus.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { createFixedAsset, postFixedAssetDepreciation } from "@/actions/fixed-asset";
import { buildLinearDepreciationSchedule } from "@/lib/fixed-assets";
import { buildFiscalYearCloseChecklist } from "@/actions/accounting-shared";
import { updateJournalEntry, validateJournalEntry } from "@/actions/accounting-journal-entries";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const ASSET_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const BUILDING_ID = "clh3x2z4k0002qh8g7z1y2v3v";
const ACCOUNT_213 = "clh3x2z4k0003qh8g7z1y2v3w";
const ACCOUNT_281 = "clh3x2z4k0004qh8g7z1y2v3x";
const ACCOUNT_681 = "clh3x2z4k0005qh8g7z1y2v3y";
const INVOICE_ID = "clh3x2z4k0006qh8g7z1y2v3z";

const input = {
  name: "Rénovation toiture",
  category: "FACADE_TOITURE",
  buildingId: BUILDING_ID,
  assetAccountId: ACCOUNT_213,
  depreciationAccountId: ACCOUNT_281,
  expenseAccountId: ACCOUNT_681,
  acquisitionDate: new Date("2026-01-01"),
  serviceStartDate: new Date("2026-01-01"),
  depreciableBase: 12000,
  residualValue: 0,
  durationMonths: 12,
} as const;

const db = prismaMock;
const fy = {
  id: "fy",
  year: 2026,
  isClosed: false,
  startDate: new Date("2026-01-01"),
  endDate: new Date("2026-12-31"),
};

type Row = Record<string, unknown>;
let asset: Row;
let line: Row & { periodStart: Date; periodEnd: Date; status: string; amount: number };
let entry: (Row & { lines: Array<{ debit: number; credit: number }>; status?: string }) | null;
let lockedAssetStatus: string | null;

const post = () => postFixedAssetDepreciation(SOCIETY_ID, { fixedAssetId: ASSET_ID, fiscalYear: 2026 });

function rawSql(query: unknown): string {
  const q = query as { sql?: string; strings?: string[] } | string[] | null;
  if (Array.isArray(q)) return q.join("?");
  return q?.sql ?? q?.strings?.join("?") ?? "";
}

beforeEach(() => {
  mockAuthSession("COMPTABLE", SOCIETY_ID);
  line = {
    id: "line",
    ...buildLinearDepreciationSchedule(input)[0],
    status: "PLANNED",
    journalEntryId: null,
  };
  asset = { id: ASSET_ID, ...input, status: "ACTIVE", depreciationLines: [line] };
  entry = null;
  lockedAssetStatus = "ACTIVE";
  // Recherche d'une écriture de sortie (OR sur les écritures de sortie) : aucune ici.
  db.fixedAsset.findFirst.mockImplementation((async ({ where }: { where?: Row } = {}) => (where?.OR ? null : asset)) as never);
  db.fixedAsset.updateMany.mockImplementation((async ({ where, data }: { where: Row; data: Row }) => {
    if (where.status && where.status !== asset.status) return { count: 0 };
    Object.assign(asset, data);
    return { count: 1 };
  }) as never);
  db.fixedAssetDepreciationLine.updateMany.mockImplementation((async ({ data }: { data: Row }) => {
    Object.assign(line, data);
    return { count: 1 };
  }) as never);
  db.fixedAssetDepreciationLine.update.mockImplementation((async ({ data }: { data: Row }) => Object.assign(line, data)) as never);
  db.fixedAssetDepreciationLine.count.mockResolvedValue(0);
  db.fixedAssetDepreciationLine.findFirst.mockImplementation((async ({ where }: { where: Row }) =>
    where.journalEntryId && where.journalEntryId === line.journalEntryId
      ? { fixedAsset: { name: input.name } }
      : null) as never);
  db.fiscalYear.findFirst.mockResolvedValue(fy as never);
  db.fiscalYear.count.mockResolvedValue(1);
  db.journalEntry.create.mockImplementation((async ({ data }: { data: Row & { lines: { create: never } } }) => {
    entry = { id: "entry", ...data, lines: data.lines.create };
    return entry;
  }) as never);
  db.journalEntry.findFirst.mockImplementation((async () => (entry ? { ...entry, fiscalYear: fy } : null)) as never);
  db.journalEntry.update.mockImplementation((async ({ data }: { data: Row & { lines?: { create: never } } }) =>
    Object.assign(entry!, data, data.lines ? { lines: data.lines.create } : {})) as never);
  db.journalEntry.updateMany.mockImplementation((async ({ data }: { data: Row }) => {
    Object.assign(entry!, data);
    return { count: 1 };
  }) as never);
  db.journalEntry.findMany.mockResolvedValue([]);
  db.journalEntryLine.findMany.mockImplementation((async () => entry?.lines ?? []) as never);
  db.accountingAccount.findMany.mockResolvedValue([
    { id: ACCOUNT_681, type: "6", code: "681100" },
    { id: ACCOUNT_281, type: "2", code: "281310" },
    { id: ACCOUNT_213, type: "2", code: "213100" },
  ] as never);
  db.$queryRaw.mockImplementation((async (query: unknown) => {
    const sql = rawSql(query);
    if (sql.includes('FROM "FixedAsset"')) return lockedAssetStatus ? [{ status: lockedAssetStatus }] : [];
    if (sql.includes('FROM "FiscalYear"')) return [{ isClosed: false }];
    if (sql.includes('FROM "JournalEntry"')) return [{ status: entry?.status ?? "BROUILLON" }];
    return [];
  }) as never);
});

describe("A363 — dotation modifiée au journal", () => {
  it("refuse la modification d'une écriture de dotation : registre et journal restent à 12 000 €", async () => {
    expect((await post()).success).toBe(true);
    expect(entry!.lines[0].debit).toBe(12000);

    const edit = await updateJournalEntry(SOCIETY_ID, "entry", {
      journalType: "OD",
      entryDate: "2026-12-31",
      label: "Dotation corrigée",
      lines: [
        { accountId: ACCOUNT_681, debit: 1200, credit: 0 },
        { accountId: ACCOUNT_281, debit: 0, credit: 1200 },
      ],
    });
    expect(edit.success).toBe(false);
    expect(edit.error).toContain("dotation d'amortissement");
    expect(edit.error).toContain("Rénovation toiture");
    expect(db.journalEntryLine.deleteMany).not.toHaveBeenCalled();
    expect(db.journalEntry.update).not.toHaveBeenCalled();

    expect((await validateJournalEntry(SOCIETY_ID, "entry")).success).toBe(true);
    expect(entry!.lines[0].debit).toBe(12000);
    expect(line).toMatchObject({ amount: 12000, journalEntryId: "entry", status: "POSTED" });
  });

  it("refait le contrôle sous le verrou de l'écriture (lien posé entre la lecture et la transaction)", async () => {
    expect((await post()).success).toBe(true);
    db.accountingAccount.findMany.mockResolvedValue([{ id: ACCOUNT_681 }, { id: ACCOUNT_281 }] as never);
    // Première lecture : pas encore de lien ; sous verrou : lien présent.
    db.fixedAssetDepreciationLine.findFirst
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce({ fixedAsset: { name: input.name } } as never);
    const edit = await updateJournalEntry(SOCIETY_ID, "entry", {
      journalType: "OD",
      entryDate: "2026-12-31",
      label: "Dotation corrigée",
      lines: [
        { accountId: ACCOUNT_681, debit: 1200, credit: 0 },
        { accountId: ACCOUNT_281, debit: 0, credit: 1200 },
      ],
    });
    expect(edit.success).toBe(false);
    expect(edit.error).toContain("dotation d'amortissement");
    expect(db.fixedAssetDepreciationLine.findFirst).toHaveBeenCalledTimes(2);
    expect(db.journalEntryLine.deleteMany).not.toHaveBeenCalled();
  });

  it("la clôture signale une dotation dont l'écriture ne correspond plus au plan (données antérieures)", async () => {
    db.journalEntry.count.mockResolvedValue(0);
    db.journalEntryLine.count.mockResolvedValue(0);
    db.fixedAssetDepreciationLine.count.mockResolvedValue(0);
    db.fixedAssetDepreciationLine.findMany.mockResolvedValue([
      {
        amount: 12000,
        fixedAsset: { name: input.name, expenseAccountId: ACCOUNT_681, depreciationAccountId: ACCOUNT_281 },
        journalEntry: {
          piece: "AMORT-Rénovation toiture-2026",
          lines: [
            { accountId: ACCOUNT_681, debit: 1200, credit: 0 },
            { accountId: ACCOUNT_281, debit: 0, credit: 1200 },
          ],
        },
      },
    ] as never);
    db.journalEntryLine.findMany.mockResolvedValue([]);
    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy.id, db);
    const check = checklist?.checks.find((c) => c.key === "depreciation");
    expect(check?.status).toBe("WARNING");
    expect(check?.detail).toContain("ne correspondent plus au plan");
    expect(check?.detail).toContain("AMORT-Rénovation toiture-2026");
  });
});

describe("A364 — une facture, un montant immobilisé", () => {
  beforeEach(() => {
    db.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    db.supplierInvoice.findFirst.mockResolvedValue({
      id: INVOICE_ID,
      buildingId: BUILDING_ID,
      status: "VALIDATED",
      amountHT: 12000,
      amountVAT: 0,
      amountTTC: 12000,
      journalEntryId: "achat",
      accountingAccountId: ACCOUNT_213,
      accountingAccount: { type: "2" },
    } as never);
    db.society.findUnique.mockResolvedValue({ vatRegime: "TVA" } as never);
    db.journalEntryLine.findMany.mockResolvedValue([{ debit: 12000, credit: 0 }] as never);
  });

  it("refuse le second plan de 12 000 € sur la même facture : 12 000 € de dotations au lieu de 24 000 €", async () => {
    const assets: Array<{ depreciableBase: number; depreciationLines: { create: Array<{ amount: number }> } }> = [];
    db.fixedAsset.findMany.mockImplementation((async () => assets.map((a) => ({ depreciableBase: a.depreciableBase }))) as never);
    db.fixedAsset.create.mockImplementation((async ({ data }: { data: never }) => {
      assets.push(data);
      return { id: `asset${assets.length}` };
    }) as never);

    const first = await createFixedAsset(SOCIETY_ID, { ...input, supplierInvoiceId: INVOICE_ID });
    const second = await createFixedAsset(SOCIETY_ID, { ...input, supplierInvoiceId: INVOICE_ID });

    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    expect(second.error).toContain("déjà immobilisée à hauteur de 12 000,00 € sur 12 000,00 €");
    expect(second.error).toContain("il reste 0,00 €");
    expect(assets).toHaveLength(1);
    expect(assets.flatMap((a) => a.depreciationLines.create).reduce((n, l) => n + l.amount, 0)).toBe(12000);
  });

  it("verrouille la facture (FOR UPDATE) avant de relire les plans liés, dans la transaction de création", async () => {
    db.fixedAsset.findMany.mockResolvedValue([]);
    db.fixedAsset.create.mockResolvedValue({ id: "asset1" } as never);
    expect((await createFixedAsset(SOCIETY_ID, { ...input, supplierInvoiceId: INVOICE_ID })).success).toBe(true);

    const lockCall = db.$queryRaw.mock.calls.findIndex((call) => {
      const sql = rawSql(call[0]);
      return sql.includes('FROM "SupplierInvoice"') && sql.includes("FOR UPDATE");
    });
    expect(lockCall).toBeGreaterThanOrEqual(0);
    const lockOrder = db.$queryRaw.mock.invocationCallOrder[lockCall];
    expect(lockOrder).toBeLessThan(db.fixedAsset.findMany.mock.invocationCallOrder[0]);
    expect(db.fixedAsset.findMany.mock.invocationCallOrder[0]).toBeLessThan(db.fixedAsset.create.mock.invocationCallOrder[0]);
  });

  it("permet la répartition entre composants dans la limite du montant immobilisé", async () => {
    const bases: number[] = [];
    db.fixedAsset.findMany.mockImplementation((async () => bases.map((b) => ({ depreciableBase: b }))) as never);
    db.fixedAsset.create.mockImplementation((async ({ data }: { data: { depreciableBase: number } }) => {
      bases.push(data.depreciableBase);
      return { id: `asset${bases.length}` };
    }) as never);

    expect((await createFixedAsset(SOCIETY_ID, { ...input, supplierInvoiceId: INVOICE_ID, depreciableBase: 8000 })).success).toBe(true);
    expect((await createFixedAsset(SOCIETY_ID, { ...input, supplierInvoiceId: INVOICE_ID, depreciableBase: 4000 })).success).toBe(true);
    const third = await createFixedAsset(SOCIETY_ID, { ...input, supplierInvoiceId: INVOICE_ID, depreciableBase: 0.01 });
    expect(third.success).toBe(false);
    expect(bases).toEqual([8000, 4000]);
  });
});

describe("A365 — clôture d'un exercice décalé", () => {
  function mockDepreciationCount() {
    db.fixedAssetDepreciationLine.count.mockImplementation((async ({ where }: { where: Row & { periodEnd?: { gte: Date; lt: Date } } }) => {
      if (where.status !== line.status) return 0;
      if (where.journalEntryId === null && line.journalEntryId !== null) return 0;
      const range = (where.periodEnd ?? where.periodStart) as { gte: Date; lt: Date } | undefined;
      if (!range) return 1;
      const date = where.periodEnd ? line.periodEnd : line.periodStart;
      return +(date >= range.gte && date < range.lt);
    }) as never);
  }

  beforeEach(() => {
    db.journalEntryLine.findMany.mockResolvedValue([]);
    db.journalEntry.count.mockResolvedValue(0);
    db.journalEntryLine.count.mockResolvedValue(0);
    db.fixedAssetDepreciationLine.findMany.mockResolvedValue([]);
  });

  it("l'exercice du 01/07/2026 au 30/06/2027 voit la dotation 2026 à générer : plus de « toutes postées »", async () => {
    const shifted = { ...fy, id: "juillet", year: 2027, startDate: new Date("2026-07-01"), endDate: new Date("2027-06-30") };
    db.fiscalYear.findFirst.mockResolvedValue(shifted as never);
    mockDepreciationCount();

    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, shifted.id, db);
    // Décision du 17/12/2026 : point bloquant distinct (relecture R15 : plus
    // de redite au point « Amortissements postés »).
    const check = checklist?.checks.find((c) => c.key === "depreciationPosting");
    expect(check?.status).toBe("BLOCKING");
    expect(checklist?.unpostedDepreciations).toBe(1);
    expect(check?.detail).toContain("1 dotation(s) calculée(s) de l'exercice non passée(s) en écriture");

    // La génération rattache la dotation à ce même exercice (même règle).
    expect((await post()).success).toBe(true);
    expect(entry!.fiscalYearId).toBe(shifted.id);
  });

  it("l'exercice du 01/07/2025 au 30/06/2026 ne compte pas une dotation qui ne peut pas y être passée", async () => {
    const previous = { ...fy, id: "juillet-2025", year: 2026, startDate: new Date("2025-07-01"), endDate: new Date("2026-06-30") };
    db.fiscalYear.findFirst.mockResolvedValue(previous as never);
    mockDepreciationCount();

    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, previous.id, db);
    expect(checklist?.unpostedDepreciations).toBe(0);
  });

  it("une dotation sans écriture (A118) suit la même règle et bloque l'exercice décalé qui la reçoit", async () => {
    const shifted = { ...fy, id: "juillet", year: 2027, startDate: new Date("2026-07-01"), endDate: new Date("2027-06-30") };
    db.fiscalYear.findFirst.mockResolvedValue(shifted as never);
    line.status = "POSTED";
    line.journalEntryId = null;
    mockDepreciationCount();

    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, shifted.id, db);
    expect(checklist?.checks.find((c) => c.key === "depreciation")?.status).toBe("BLOCKING");
    expect(checklist?.canClose).toBe(false);
  });
});

describe("A366 — immobilisation sortie", () => {
  it("refuse la dotation d'une immobilisation sortie et conserve son statut", async () => {
    asset.status = "DISPOSED";
    const result = await post();
    expect(result.success).toBe(false);
    expect(result.error).toContain("sortie du patrimoine");
    expect(db.journalEntry.create).not.toHaveBeenCalled();
    expect(line.status).toBe("PLANNED");
    expect(asset.status).toBe("DISPOSED");
  });

  it("refuse si l'immobilisation est sortie entre la lecture et la transaction (statut relu sous verrou)", async () => {
    lockedAssetStatus = "DISPOSED";
    const result = await post();
    expect(result.success).toBe(false);
    expect(result.error).toContain("sortie du patrimoine");
    expect(db.journalEntry.create).not.toHaveBeenCalled();
  });

  it("ne remplace jamais un statut de sortie par « amortie » (écriture conditionnelle)", async () => {
    expect((await post()).success).toBe(true);
    expect(db.fixedAsset.updateMany).toHaveBeenCalledWith({
      where: { id: ASSET_ID, societyId: SOCIETY_ID, status: "ACTIVE" },
      data: { status: "FULLY_DEPRECIATED" },
    });
    expect(db.fixedAsset.update).not.toHaveBeenCalled();
    expect(asset.status).toBe("FULLY_DEPRECIATED");
  });

  it("ordre des verrous : exercice, puis dotation, puis immobilisation, puis écriture", async () => {
    expect((await post()).success).toBe(true);
    const calls = db.$queryRaw.mock.calls.map((call) => rawSql(call[0]));
    const order = db.$queryRaw.mock.invocationCallOrder;
    const fiscalYearLock = order[calls.findIndex((sql) => sql.includes('FROM "FiscalYear"'))];
    const assetLock = order[calls.findIndex((sql) => sql.includes('FROM "FixedAsset"'))];
    const claim = db.fixedAssetDepreciationLine.updateMany.mock.invocationCallOrder[0];
    const create = db.journalEntry.create.mock.invocationCallOrder[0];
    expect(fiscalYearLock).toBeLessThan(claim);
    expect(claim).toBeLessThan(assetLock);
    expect(assetLock).toBeLessThan(create);
  });
});

describe("Relecture adverse de 458d2b27", () => {
  it("C1 — un actif sorti n'entre plus dans les comptages bloquants : avertissement à régulariser", async () => {
    db.journalEntryLine.findMany.mockResolvedValue([]);
    db.journalEntry.count.mockResolvedValue(0);
    db.journalEntryLine.count.mockResolvedValue(0);
    db.fixedAssetDepreciationLine.findMany.mockResolvedValue([]);
    // Dotation sans écriture d'un actif DISPOSED.
    db.fixedAssetDepreciationLine.count.mockImplementation((async ({ where }: { where: { fixedAsset: { status: { notIn?: string[]; in?: string[] } } } }) => {
      const status = where.fixedAsset.status;
      if (status.notIn) return status.notIn.includes("DISPOSED") ? 0 : 1;
      if (status.in) return status.in.includes("DISPOSED") ? 1 : 0;
      return 1;
    }) as never);
    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy.id, db);
    const check = checklist?.checks.find((c) => c.key === "depreciation");
    expect(check?.status).toBe("WARNING");
    expect(check?.detail).toContain("actif sorti : dotation à régulariser avec l'expert-comptable");
    expect(checklist?.checks.filter((c) => c.status === "BLOCKING").map((c) => c.key)).not.toContain("depreciation");
  });

  it("M2 — clé étrangère rompue (écriture d'achat supprimée entre-temps) : message explicite", async () => {
    db.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    db.fixedAsset.create.mockRejectedValue(
      Object.assign(new Error("Foreign key constraint violated"), {
        code: "P2003",
        meta: { field_name: "FixedAsset_acquisitionJournalEntryId_fkey (index)" },
      })
    );
    const result = await createFixedAsset(SOCIETY_ID, input);
    expect(result).toEqual({ success: false, error: "L'écriture d'achat vient d'être supprimée : rechargez la page" });
  });

  it("M2 — le message de clé étrangère nomme l'élément disparu (facture, immeuble)", async () => {
    db.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    db.fixedAsset.create.mockRejectedValueOnce(
      Object.assign(new Error("fk"), { code: "P2003", meta: { field_name: "FixedAsset_buildingId_fkey (index)" } })
    );
    expect((await createFixedAsset(SOCIETY_ID, input)).error).toBe("L'immeuble vient d'être supprimé : rechargez la page");
    // Métadonnées de l'adaptateur (Prisma 7) : contrainte imbriquée.
    db.fixedAsset.create.mockRejectedValueOnce(
      Object.assign(new Error("fk"), {
        code: "P2003",
        meta: { driverAdapterError: { cause: { constraint: { index: "FixedAsset_supplierInvoiceId_fkey" } } } },
      })
    );
    expect((await createFixedAsset(SOCIETY_ID, input)).error).toBe(
      "La facture fournisseur vient d'être supprimée : rechargez la page"
    );
    db.fixedAsset.create.mockRejectedValueOnce(Object.assign(new Error("fk"), { code: "P2003" }));
    expect((await createFixedAsset(SOCIETY_ID, input)).error).toBe(
      "La facture, l'immeuble ou l'écriture d'achat vient d'être supprimé : rechargez la page"
    );
  });

  it("M3 — écriture d'achat d'une autre société refusée (anti-IDOR)", async () => {
    db.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    db.journalEntry.findFirst.mockResolvedValue(null as never);
    const result = await createFixedAsset(SOCIETY_ID, { ...input, acquisitionJournalEntryId: "clh3x2z4k0009qh8g7z1y2v3z" });
    expect(result).toEqual({ success: false, error: "Écriture d'achat introuvable" });
    expect(db.journalEntry.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "clh3x2z4k0009qh8g7z1y2v3z", societyId: SOCIETY_ID } })
    );
    expect(db.fixedAsset.create).not.toHaveBeenCalled();
  });

  it("M3 — même plafond sur une écriture d'achat sans facture déjà liée à un plan", async () => {
    const ACQ = "clh3x2z4k0009qh8g7z1y2v3z";
    db.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    db.journalEntry.findFirst.mockResolvedValue({ id: ACQ } as never);
    db.journalEntryLine.findMany.mockResolvedValue([{ debit: 12000, credit: 0 }] as never);
    const bases: number[] = [];
    db.fixedAsset.findMany.mockImplementation((async () => bases.map((b) => ({ depreciableBase: b }))) as never);
    db.fixedAsset.create.mockImplementation((async ({ data }: { data: { depreciableBase: number } }) => {
      bases.push(data.depreciableBase);
      return { id: `asset${bases.length}` };
    }) as never);

    expect((await createFixedAsset(SOCIETY_ID, { ...input, acquisitionJournalEntryId: ACQ })).success).toBe(true);
    const second = await createFixedAsset(SOCIETY_ID, { ...input, acquisitionJournalEntryId: ACQ });
    expect(second.success).toBe(false);
    expect(second.error).toContain("Cette écriture d'achat est déjà immobilisée à hauteur de 12 000,00 €");
    expect(bases).toEqual([12000]);
    // Verrou consultatif de l'écriture pris avant la relecture des plans liés.
    expect(db.$executeRaw).toHaveBeenCalled();
    expect(db.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(db.fixedAsset.findMany.mock.invocationCallOrder[0]);
    expect(db.fixedAsset.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { societyId: SOCIETY_ID, OR: [{ acquisitionJournalEntryId: ACQ, assetAccountId: ACCOUNT_213 }] },
      })
    );
  });
});

describe("Relecture de c9be42a7 — mineurs", () => {
  const ACQ_INVOICE = "clh3x2z4k0010qh8g7z1y2v3a";
  const OTHER_ENTRY = "clh3x2z4k0011qh8g7z1y2v3b";
  const ACCOUNT_2135 = "clh3x2z4k0012qh8g7z1y2v3c";

  beforeEach(() => {
    db.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    db.journalEntry.findFirst.mockImplementation((async ({ where }: { where: Row }) => ({ id: where.id })) as never);
    db.society.findUnique.mockResolvedValue({ vatRegime: "TVA" } as never);
  });

  function mockInvoice(journalEntryId: string | null) {
    return {
      id: INVOICE_ID,
      buildingId: BUILDING_ID,
      amountHT: 12000,
      amountVAT: 0,
      amountTTC: 12000,
      journalEntryId,
      accountingAccountId: ACCOUNT_213,
      accountingAccount: { type: "2" },
    };
  }

  it("m1 — facture fournie : une autre écriture d'achat envoyée par le client est refusée (plus de 24 000 € pour 12 000 €)", async () => {
    db.supplierInvoice.findFirst.mockResolvedValue(mockInvoice(ACQ_INVOICE) as never);
    db.journalEntryLine.findMany.mockResolvedValue([{ debit: 12000, credit: 0 }] as never);
    const assets: Array<{ depreciableBase: number; acquisitionJournalEntryId: string | null }> = [];
    db.fixedAsset.findMany.mockImplementation((async () => assets) as never);
    db.fixedAsset.create.mockImplementation((async ({ data }: { data: (typeof assets)[number] }) => {
      assets.push(data);
      return { id: `asset${assets.length}` };
    }) as never);

    expect((await createFixedAsset(SOCIETY_ID, { ...input, supplierInvoiceId: INVOICE_ID })).success).toBe(true);
    const second = await createFixedAsset(SOCIETY_ID, {
      ...input,
      supplierInvoiceId: INVOICE_ID,
      acquisitionJournalEntryId: OTHER_ENTRY,
    });
    expect(second).toEqual({
      success: false,
      error: "L'écriture d'achat indiquée n'est pas celle de la facture fournisseur : rechargez la page",
    });
    expect(assets).toHaveLength(1);
    expect(assets[0].acquisitionJournalEntryId).toBe(ACQ_INVOICE);
  });

  it("m1 — l'écriture de la facture relue sous verrou fait foi (changée entre la lecture et la transaction)", async () => {
    db.supplierInvoice.findFirst
      .mockResolvedValueOnce(mockInvoice(ACQ_INVOICE) as never)
      .mockResolvedValueOnce(mockInvoice(OTHER_ENTRY) as never);
    db.fixedAsset.findMany.mockResolvedValue([]);
    db.fixedAsset.create.mockResolvedValue({ id: "asset1" } as never);
    const result = await createFixedAsset(SOCIETY_ID, {
      ...input,
      supplierInvoiceId: INVOICE_ID,
      acquisitionJournalEntryId: ACQ_INVOICE,
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("n'est pas celle de la facture fournisseur");
    expect(db.fixedAsset.create).not.toHaveBeenCalled();
  });

  it("m1 — sans valeur du client, l'immobilisation reprend l'écriture de la facture relue sous verrou", async () => {
    db.supplierInvoice.findFirst
      .mockResolvedValueOnce(mockInvoice(ACQ_INVOICE) as never)
      .mockResolvedValueOnce(mockInvoice(OTHER_ENTRY) as never);
    db.journalEntryLine.findMany.mockResolvedValue([{ debit: 12000, credit: 0 }] as never);
    db.fixedAsset.findMany.mockResolvedValue([]);
    db.fixedAsset.create.mockResolvedValue({ id: "asset1" } as never);
    expect((await createFixedAsset(SOCIETY_ID, { ...input, supplierInvoiceId: INVOICE_ID })).success).toBe(true);
    expect(db.fixedAsset.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ acquisitionJournalEntryId: OTHER_ENTRY }) })
    );
  });

  it("m2 — sans facture, 213100 = 8 000 € et 213500 = 4 000 € : le plan de 4 000 € sur 213500 est accepté", async () => {
    const entryLines: Record<string, Array<{ debit: number; credit: number }>> = {
      [ACCOUNT_213]: [{ debit: 8000, credit: 0 }],
      [ACCOUNT_2135]: [{ debit: 4000, credit: 0 }],
    };
    db.journalEntryLine.findMany.mockImplementation((async ({ where }: { where: { accountId: string } }) =>
      entryLines[where.accountId] ?? []) as never);
    db.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_681, type: "6", code: "681100" },
      { id: ACCOUNT_281, type: "2", code: "281310" },
      { id: ACCOUNT_213, type: "2", code: "213100" },
      { id: ACCOUNT_2135, type: "2", code: "213500" },
    ] as never);
    const assets: Array<{ depreciableBase: number; acquisitionJournalEntryId: string; assetAccountId: string }> = [];
    db.fixedAsset.findMany.mockImplementation((async ({ where }: { where: { OR: Array<Row> } }) =>
      assets.filter((a) =>
        where.OR.some((cond) => Object.entries(cond).every(([key, value]) => (a as Row)[key] === value))
      )) as never);
    db.fixedAsset.create.mockImplementation((async ({ data }: { data: (typeof assets)[number] }) => {
      assets.push(data);
      return { id: `asset${assets.length}` };
    }) as never);

    expect(
      (await createFixedAsset(SOCIETY_ID, { ...input, depreciableBase: 8000, acquisitionJournalEntryId: OTHER_ENTRY })).success
    ).toBe(true);
    const second = await createFixedAsset(SOCIETY_ID, {
      ...input,
      assetAccountId: ACCOUNT_2135,
      depreciableBase: 4000,
      acquisitionJournalEntryId: OTHER_ENTRY,
    });
    expect(second.success).toBe(true);
    // Le plafond reste appliqué compte par compte.
    const third = await createFixedAsset(SOCIETY_ID, {
      ...input,
      assetAccountId: ACCOUNT_2135,
      depreciableBase: 0.01,
      acquisitionJournalEntryId: OTHER_ENTRY,
    });
    expect(third.success).toBe(false);
    expect(third.error).toContain("4 000,00 € sur 4 000,00 €");
    expect(assets.map((a) => a.depreciableBase)).toEqual([8000, 4000]);
  });
});
