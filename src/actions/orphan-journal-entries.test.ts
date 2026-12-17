/**
 * Rattachement des écritures orphelines (relecture du chantier A294, point 11) :
 * exercice verrouillé et relu dans la transaction, seules les orphelines datées
 * dans l'exercice y sont rattachées.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { attachOrphansToFiscalYear } from "./orphan-journal-entries";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const FISCAL_YEAR_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const FY_2025 = { id: FISCAL_YEAR_ID, year: 2025, isClosed: false, startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31") };

describe("attachOrphansToFiscalYear", () => {
  it("ne rattache que les orphelines datées dans l'exercice, sous verrou FOR SHARE", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(FY_2025 as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
    prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 3 } as never);

    const r = await attachOrphansToFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(r).toEqual({ success: true, data: { updated: 3 } });
    const where = prismaMock.journalEntry.updateMany.mock.calls[0][0]!.where as {
      fiscalYearId: null;
      entryDate: { gte: Date; lt: Date };
    };
    expect(where.fiscalYearId).toBeNull();
    expect(where.entryDate.gte).toBeInstanceOf(Date);
    expect(where.entryDate.lt).toBeInstanceOf(Date);
    const sqls = prismaMock.$queryRaw.mock.calls.map((call) => (call[0] as unknown as string[]).join("?"));
    // Relecture R17 : société, puis exercice (FOR SHARE), puis orphelines triées.
    expect(sqls[0]).toMatch(/FROM "Society"[\s\S]*FOR NO KEY UPDATE/);
    expect(sqls[1]).toMatch(/FROM "FiscalYear"[\s\S]*FOR SHARE/);
    expect(sqls[2]).toMatch(/FROM "JournalEntry"[\s\S]*ORDER BY "id"[\s\S]*FOR UPDATE/);
  });

  it("exercice clôturé entre-temps (relu sous verrou) : refus, rien n'est rattaché", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(FY_2025 as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: true }] as never);

    const r = await attachOrphansToFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(r).toEqual({ success: false, error: "Impossible de rattacher à un exercice clos. Choisissez un exercice ouvert." });
    expect(prismaMock.journalEntry.updateMany).not.toHaveBeenCalled();
  });

  it("aucune orpheline datée dans l'exercice : message explicite", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.fiscalYear.findFirst.mockResolvedValue(FY_2025 as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false }] as never);
    prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 0 } as never);

    const r = await attachOrphansToFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/Aucune écriture orpheline n'est datée dans l'exercice 2025/);
  });
});
