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
