/**
 * Décision du 17/12/2026 « Bloquer la clôture » : la clôture d'un exercice est
 * refusée tant que des dotations calculées de cet exercice ne sont pas passées
 * en écriture. Les plans invalides (mise en service antérieure à
 * l'acquisition) sont signalés à part : leur dotation n'est pas calculable.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { buildFiscalYearCloseChecklist } from "./accounting-shared";
import { closeFiscalYear } from "./accounting-fiscal-years";
import { createFixedAsset } from "./fixed-asset";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const VALID_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const INVERTED_ID = "clh3x2z4k0009qh8g7z1y2v3u";
const fy2026 = { id: "fy26", year: 2026, isClosed: false, startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31") };

type AssetWhere = { id?: { in?: string[]; notIn?: string[] }; status?: { in?: string[] } };
type Line = { assetId: string; name: string; status: "PLANNED" | "POSTED"; journalEntryId: string | null; amount: number };

let lines: Line[];
let assets: Array<{ id: string; name: string; acquisitionDate: Date; serviceStartDate: Date }>;

function matching(where: Record<string, unknown>): Line[] {
  const assetWhere = (where.fixedAsset ?? {}) as AssetWhere;
  if (assetWhere.status?.in) return []; // actifs sortis
  return lines.filter((line) => {
    if (assetWhere.id?.notIn?.includes(line.assetId)) return false;
    if (assetWhere.id?.in && !assetWhere.id.in.includes(line.assetId)) return false;
    if (where.status && where.status !== line.status) return false;
    if (where.journalEntryId === null && line.journalEntryId !== null) return false;
    const amountWhere = where.amount as { gt?: number; gte?: number } | undefined;
    if (amountWhere?.gt !== undefined && !(line.amount > amountWhere.gt)) return false;
    if (amountWhere?.gte !== undefined && !(line.amount >= amountWhere.gte)) return false;
    return true;
  });
}

beforeEach(() => {
  mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
  assets = [
    { id: VALID_ID, name: "Toiture", acquisitionDate: new Date("2026-01-01"), serviceStartDate: new Date("2026-01-01") },
    { id: INVERTED_ID, name: "Façade", acquisitionDate: new Date("2027-01-01"), serviceStartDate: new Date("2026-01-01") },
  ];
  lines = [];
  prismaMock.fiscalYear.findFirst.mockResolvedValue(fy2026 as never);
  prismaMock.journalEntry.count.mockResolvedValue(0);
  prismaMock.journalEntryLine.count.mockResolvedValue(0);
  prismaMock.journalEntryLine.findMany.mockResolvedValue([]);
  prismaMock.fixedAsset.count.mockResolvedValue(0);
  prismaMock.fixedAsset.findMany.mockImplementation((async () =>
    assets.filter((asset) => lines.some((line) => line.assetId === asset.id && line.status === "PLANNED"))) as never);
  prismaMock.fixedAssetDepreciationLine.count.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
    matching(where).length) as never);
  prismaMock.fixedAssetDepreciationLine.findMany.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
    where.status === "PLANNED"
      ? matching(where).map((line) => ({ amount: line.amount, fixedAsset: { id: line.assetId, name: line.name } }))
      : []) as never);
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
  prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false, year: 2026 }] as never);
});

describe("décision du 17/12/2026 — dotations calculées non passées en écriture", () => {
  it("point BLOQUANT : nombre, montant et liens vers les fiches ; clôture refusée", async () => {
    lines = [
      { assetId: VALID_ID, name: "Toiture", status: "PLANNED", journalEntryId: null, amount: 1200 },
      { assetId: VALID_ID, name: "Toiture", status: "PLANNED", journalEntryId: null, amount: 300.5 },
    ];
    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy2026.id, prismaMock as never);
    const check = checklist?.checks.find((c) => c.key === "depreciationPosting");

    expect(check?.status).toBe("BLOCKING");
    expect(checklist?.canClose).toBe(false);
    expect(check?.detail).toMatch(/2 dotation\(s\) calculée\(s\) de l'exercice non passée\(s\) en écriture \(1\s500,50\s€\)/);
    expect(check?.links).toEqual([
      { href: `/comptabilite/immobilisations/${VALID_ID}`, label: expect.stringMatching(/^Toiture \(1\s500,50\s€\)$/) },
    ]);

    const result = await closeFiscalYear(SOCIETY_ID, fy2026.id);
    expect(result.success).toBe(false);
    expect(result.error).toContain("non passée(s) en écriture");
    expect(prismaMock.fiscalYear.updateMany).not.toHaveBeenCalled();
  });

  it("toutes les dotations calculées passées : point validé", async () => {
    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy2026.id, prismaMock as never);
    const check = checklist?.checks.find((c) => c.key === "depreciationPosting");
    expect(check?.status).toBe("PASS");
    expect(check?.detail).toBe("Toutes les dotations calculées de l'exercice sont passées en écriture");
    expect(checklist?.canClose).toBe(true);
  });

  it("plan invalide (dates inversées) : signalé à part, non exigé — dotation non calculable, marche à suivre", async () => {
    lines = [{ assetId: INVERTED_ID, name: "Façade", status: "PLANNED", journalEntryId: null, amount: 6000 }];
    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy2026.id, prismaMock as never);
    const posting = checklist?.checks.find((c) => c.key === "depreciationPosting");
    const depreciation = checklist?.checks.find((c) => c.key === "depreciation");

    expect(posting?.status).toBe("PASS");
    expect(posting?.detail).toContain("1 immobilisation(s) au plan invalide");
    expect(posting?.detail).toContain("leur dotation n'est pas calculable, la clôture ne peut donc pas l'exiger");
    expect(checklist?.canClose).toBe(true);
    expect(depreciation?.status).toBe("WARNING");
    expect(depreciation?.detail).toContain("la dotation n'est pas calculable et la clôture ne peut donc pas l'exiger");
    expect(depreciation?.detail).toContain("Avec l'expert-comptable");
    expect(depreciation?.links).toEqual([{ href: `/comptabilite/immobilisations/${INVERTED_ID}`, label: "Façade" }]);
  });
});

describe("relecture R15 — dotation en attente de montant nul ou négatif", () => {
  it("exclue du point bloquant (la génération la refuse)", async () => {
    lines = [{ assetId: VALID_ID, name: "Toiture", status: "PLANNED", journalEntryId: null, amount: 0 }];
    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy2026.id, prismaMock as never);
    expect(checklist?.checks.find((c) => c.key === "depreciationPosting")?.status).toBe("PASS");
    expect(checklist?.canClose).toBe(true);
  });

  it("règle des centimes : 0,004 € (0 centime) ne bloque pas, 0,005 € (1 centime) bloque", async () => {
    lines = [{ assetId: VALID_ID, name: "Toiture", status: "PLANNED", journalEntryId: null, amount: 0.004 }];
    let checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy2026.id, prismaMock as never);
    expect(checklist?.checks.find((c) => c.key === "depreciationPosting")?.status).toBe("PASS");
    lines = [{ assetId: VALID_ID, name: "Toiture", status: "PLANNED", journalEntryId: null, amount: 0.005 }];
    checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy2026.id, prismaMock as never);
    expect(checklist?.checks.find((c) => c.key === "depreciationPosting")?.status).toBe("BLOCKING");
  });

  it("le point « Amortissements postés » ne compte plus les dotations non passées (redite retirée)", async () => {
    lines = [{ assetId: VALID_ID, name: "Toiture", status: "PLANNED", journalEntryId: null, amount: 1200 }];
    const checklist = await buildFiscalYearCloseChecklist(SOCIETY_ID, fy2026.id, prismaMock as never);
    const depreciation = checklist?.checks.find((c) => c.key === "depreciation");
    expect(depreciation?.status).toBe("PASS");
    expect(depreciation?.detail).not.toContain("à poster");
  });
});

describe("décision du 17/12/2026 « Refuser la création » — dotation dans un exercice clos", () => {
  const BUILDING_ID = "clh3x2z4k0002qh8g7z1y2v3v";
  const ACCOUNT_213 = "clh3x2z4k0003qh8g7z1y2v3w";
  const ACCOUNT_281 = "clh3x2z4k0004qh8g7z1y2v3x";
  const ACCOUNT_681 = "clh3x2z4k0005qh8g7z1y2v3y";
  const input = {
    name: "Toiture",
    category: "FACADE_TOITURE",
    buildingId: BUILDING_ID,
    assetAccountId: ACCOUNT_213,
    depreciationAccountId: ACCOUNT_281,
    expenseAccountId: ACCOUNT_681,
    acquisitionDate: new Date("2026-03-01"),
    serviceStartDate: new Date("2026-03-01"),
    depreciableBase: 12000,
    residualValue: 0,
    durationMonths: 120,
  } as const;
  const fy2027 = { id: "fy27", year: 2027, isClosed: false, startDate: new Date("2027-01-01"), endDate: new Date("2027-12-31") };
  let closed2026: boolean;
  let closeCommitsWhileWaiting: boolean;

  function rawSql(query: unknown): string {
    const q = query as { sql?: string; strings?: string[] } | string[] | null;
    if (Array.isArray(q)) return q.join("?");
    return q?.sql ?? q?.strings?.join("?") ?? "";
  }

  beforeEach(() => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    closed2026 = false;
    closeCommitsWhileWaiting = false;
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_213, code: "213100", type: "2" },
      { id: ACCOUNT_281, code: "281310", type: "2" },
      { id: ACCOUNT_681, code: "681100", type: "6" },
    ] as never);
    prismaMock.fixedAsset.create.mockResolvedValue({ id: VALID_ID } as never);
    // Verrou partagé des exercices : la clôture concurrente (FOR UPDATE) se
    // termine pendant l'attente — la lecture suivante voit l'exercice clos.
    prismaMock.$queryRaw.mockImplementation((async (query: unknown) => {
      if (rawSql(query).includes('FROM "FiscalYear"') && closeCommitsWhileWaiting) closed2026 = true;
      return [];
    }) as never);
    prismaMock.fiscalYear.findMany.mockImplementation((async () => [
      { ...fy2026, isClosed: closed2026 },
      fy2027,
    ]) as never);
  });

  function expectRefusal(result: { success: boolean; error?: string }) {
    expect(result.success).toBe(false);
    expect(result.error).toContain("exercice clôturé (2026)");
    expect(result.error).toContain("reprenez le bien avec l'expert-comptable");
    expect(result.error).toContain("mise en service postérieure à la clôture");
    expect(prismaMock.fixedAsset.create).not.toHaveBeenCalled();
  }

  it("(a) création pendant la clôture : attend le verrou de l'exercice, voit la clôture et refuse", async () => {
    closeCommitsWhileWaiting = true;
    const result = await createFixedAsset(SOCIETY_ID, input);
    expectRefusal(result);
    // Verrou FOR SHARE des exercices pris AVANT la lecture de leur état.
    const lockIndex = prismaMock.$queryRaw.mock.calls.findIndex((call) => {
      const sql = rawSql(call[0]);
      return sql.includes('FROM "FiscalYear"') && sql.includes("FOR SHARE");
    });
    expect(lockIndex).toBeGreaterThanOrEqual(0);
    expect(prismaMock.$queryRaw.mock.invocationCallOrder[lockIndex]).toBeLessThan(
      prismaMock.fiscalYear.findMany.mock.invocationCallOrder[0]
    );
  });

  it("transaction avec délais explicites (attente 15 s, durée 30 s) ; délai expiré : message clair", async () => {
    await createFixedAsset(SOCIETY_ID, input);
    expect(prismaMock.$transaction.mock.calls[0][1]).toEqual({ maxWait: 15_000, timeout: 30_000 });

    prismaMock.$transaction.mockRejectedValueOnce(Object.assign(new Error("Transaction already closed"), { code: "P2028" }));
    const result = await createFixedAsset(SOCIETY_ID, input);
    expect(result.success).toBe(false);
    expect(result.error).toContain("attendu trop longtemps");
    expect(result.error).toContain("Rien n'a été créé");
  });

  it("(b) création après la clôture : refusée avec la marche à suivre", async () => {
    closed2026 = true;
    expectRefusal(await createFixedAsset(SOCIETY_ID, input));
  });

  it("exercices ouverts (ou pas encore créés) : création acceptée", async () => {
    const result = await createFixedAsset(SOCIETY_ID, input);
    expect(result.success).toBe(true);
    expect(prismaMock.fixedAsset.create).toHaveBeenCalled();
  });

  it("mise en service postérieure à la clôture : aucune dotation dans l'exercice clos, création acceptée", async () => {
    closed2026 = true;
    const result = await createFixedAsset(SOCIETY_ID, { ...input, acquisitionDate: new Date("2027-01-15"), serviceStartDate: new Date("2027-01-15") });
    expect(result.success).toBe(true);
  });
});
