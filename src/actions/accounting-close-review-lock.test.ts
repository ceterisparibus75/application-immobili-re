/**
 * Clôture et révision des comptes (dernier lot, 17/12/2026) : une révision
 * modifiée entre le calcul de la liste de contrôle et la clôture ne passe plus.
 * Les points bloquants sont recalculés dans la transaction de clôture, sous le
 * verrou de l'exercice (`FOR UPDATE` sur FiscalYear, le même que
 * `updateAccountReview`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/actions/accounting-fec-numbering", () => ({
  assignFecNumbersToFiscalYear: vi.fn().mockResolvedValue({ success: true }),
}));
// Empreintes : toute révision validée est considérée à jour (le sujet est le verrou, pas A161).
vi.mock("@/lib/account-review-fingerprint", () => ({
  emptyMovementFingerprint: () => ({}),
  loadAccountMovementFingerprints: vi.fn().mockResolvedValue(new Map()),
  reviewFreshness: () => "CURRENT",
}));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { closeFiscalYear } from "./accounting-fiscal-years";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const FISCAL_YEAR_ID = "clh3x2z4k0001qh8g7z1y2v3u";

describe("closeFiscalYear — révision modifiée pendant la clôture", () => {
  let state: { reviewStatus: "REVIEWED" | "ISSUE"; isClosed: boolean };

  beforeEach(() => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    state = { reviewStatus: "REVIEWED", isClosed: false };

    prismaMock.fiscalYear.findFirst.mockImplementation((async () => ({
      id: FISCAL_YEAR_ID, year: 2025, isClosed: state.isClosed,
      startDate: new Date("2025-01-01"), endDate: new Date("2025-12-31"),
    })) as never);
    prismaMock.$queryRaw.mockImplementation((async () => [{ isClosed: state.isClosed, year: 2025 }]) as never);
    prismaMock.journalEntry.count.mockResolvedValue(0);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([
      { debit: 10, credit: 0, accountId: "a" },
      { debit: 0, credit: 10, accountId: "b" },
    ] as never);
    prismaMock.journalEntryLine.count.mockResolvedValue(0);
    prismaMock.fixedAssetDepreciationLine.count.mockResolvedValue(0);
    prismaMock.accountReview.findMany.mockImplementation((async () =>
      state.reviewStatus === "REVIEWED"
        ? [{ accountId: "a", reviewedFingerprint: {} }, { accountId: "b", reviewedFingerprint: {} }]
        : [{ accountId: "b", reviewedFingerprint: {} }]) as never);
    prismaMock.accountReview.count.mockImplementation((async () => (state.reviewStatus === "ISSUE" ? 1 : 0)) as never);
    prismaMock.fiscalYear.updateMany.mockImplementation((async () => {
      state.isClosed = true;
      return { count: 1 };
    }) as never);
    prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 2 } as never);
  });

  it("sans changement : la clôture passe, sous le verrou de l'exercice", async () => {
    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result).toEqual({ success: true });
    expect(state.isClosed).toBe(true);
    const lockSql = (prismaMock.$queryRaw.mock.calls[0][0] as unknown as string[]).join("?");
    expect(lockSql).toContain('FROM "FiscalYear"');
    expect(lockSql).toContain("FOR UPDATE");
  });

  it("un point de révision ouvert juste avant la transaction bloque la clôture", async () => {
    // La révision du compte « a » repasse en anomalie (updateAccountReview validé) après le
    // premier calcul de la liste de contrôle, avant que la clôture n'obtienne le verrou.
    prismaMock.$transaction.mockImplementation((async (fn: (tx: typeof prismaMock) => Promise<unknown>) => {
      state.reviewStatus = "ISSUE";
      return fn(prismaMock);
    }) as never);

    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/point de révision ouvert/);
    expect(prismaMock.fiscalYear.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.updateMany).not.toHaveBeenCalled();
    expect(state.isClosed).toBe(false);
  });

  it("exercice clôturé entre-temps (lu sous verrou) : « déjà clôturé », rien n'est écrit", async () => {
    prismaMock.$transaction.mockImplementation((async (fn: (tx: typeof prismaMock) => Promise<unknown>) => {
      state.isClosed = true;
      return fn(prismaMock);
    }) as never);
    // L'autre clôture a tout fait (A296) : rien à verrouiller, numéroter ni figer.
    prismaMock.journalEntry.updateMany.mockResolvedValue({ count: 0 } as never);

    const result = await closeFiscalYear(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(result).toEqual({ success: false, error: "Cet exercice est déjà clôturé" });
    expect(prismaMock.fiscalYear.updateMany).not.toHaveBeenCalled();
  });
});
