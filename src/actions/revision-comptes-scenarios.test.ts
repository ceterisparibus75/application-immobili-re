// Scénarios de l'audit Codex du 16/12/2026 sur la révision des comptes (A161 à A164).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { getAccountReviewBoard, updateAccountReview } from "./account-review";
import { getFiscalYearCloseChecklist } from "./accounting";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const FISCAL_YEAR_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const ACC_512 = "clh3x2z4k0002qh8g7z1y2v3v";
const ACC_706 = "clh3x2z4k0003qh8g7z1y2v3w";

const FISCAL_YEAR = {
  id: FISCAL_YEAR_ID,
  societyId: SOCIETY_ID,
  year: 2026,
  startDate: new Date("2026-01-01T00:00:00.000Z"),
  endDate: new Date("2026-12-31T00:00:00.000Z"),
  isClosed: false,
};

function linesFor(amount: number, entryId = "entry-1") {
  const entry = { entryDate: new Date("2026-03-15T10:00:00.000Z"), updatedAt: new Date("2026-03-15T10:00:00.000Z") };
  return [
    { id: `${entryId}-l1`, accountId: ACC_512, debit: amount, credit: 0, journalEntry: entry },
    { id: `${entryId}-l2`, accountId: ACC_706, debit: 0, credit: amount, journalEntry: entry },
  ];
}

type StoredReview = { accountId: string; status: string; reviewedFingerprint: unknown; reviewedAt: Date; reviewedById: string; note: string | null };

/** Valide le 512 et le 706 sur les mouvements fournis et renvoie les révisions telles qu'enregistrées. */
async function validateBothAccounts(amount: number): Promise<StoredReview[]> {
  prismaMock.fiscalYear.findFirst.mockResolvedValue(FISCAL_YEAR as never);
  prismaMock.journalEntryLine.findMany.mockResolvedValue(linesFor(amount) as never);
  const stored: StoredReview[] = [];
  for (const accountId of [ACC_512, ACC_706]) {
    prismaMock.accountingAccount.findFirst.mockResolvedValue({ id: accountId } as never);
    prismaMock.accountReview.upsert.mockImplementationOnce(((args: { create: Record<string, unknown> }) => {
      stored.push({
        accountId,
        status: args.create.status as string,
        reviewedFingerprint: args.create.reviewedFingerprint,
        reviewedAt: args.create.reviewedAt as Date,
        reviewedById: args.create.reviewedById as string,
        note: (args.create.note as string | null) ?? null,
      });
      return Promise.resolve({ id: `review-${accountId}` });
    }) as never);
    const result = await updateAccountReview(SOCIETY_ID, {
      fiscalYearId: FISCAL_YEAR_ID,
      accountId,
      status: "REVIEWED",
      note: null,
    });
    expect(result.success).toBe(true);
  }
  return stored;
}

beforeEach(() => {
  mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
  // Verrou de l'exercice (SELECT … FOR UPDATE) : exercice ouvert par défaut.
  prismaMock.$queryRaw.mockResolvedValue([{ isClosed: false, year: 2026 }] as never);
});

describe("A161 — une révision validée devient « à revoir » quand les mouvements changent", () => {
  it("512 et 706 révisés à 100 / −100, mouvements portés à 9 800 / −9 800 : clôture refusée", async () => {
    const stored = await validateBothAccounts(100);

    // Les mouvements passent à 9 800 / −9 800 après la révision.
    prismaMock.journalEntryLine.findMany.mockResolvedValue(linesFor(9800) as never);
    prismaMock.accountReview.findMany.mockResolvedValue(stored as never);
    prismaMock.accountReview.count.mockImplementation(((args: { where: { status: string } }) =>
      Promise.resolve(args.where.status === "REVIEWED" ? stored.length : 0)) as never);
    prismaMock.journalEntry.count.mockResolvedValue(0);
    prismaMock.journalEntryLine.count.mockResolvedValue(0);
    prismaMock.fixedAssetDepreciationLine.count.mockResolvedValue(0);

    const checklist = await getFiscalYearCloseChecklist(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(checklist.success).toBe(true);
    const reviews = checklist.data?.checks.find((check) => check.key === "reviews");
    expect(reviews?.status).toBe("BLOCKING");
    expect(reviews?.detail).not.toBe("Tous les comptes mouvementés sont revus");
    expect(reviews?.detail).toMatch(/mouvements ont changé depuis la révision/);
    expect(checklist.data?.canClose).toBe(false);
  });

  it("le tableau de révision signale les deux comptes comme modifiés depuis la révision", async () => {
    const stored = await validateBothAccounts(100);

    prismaMock.journalEntryLine.findMany.mockResolvedValue(linesFor(9800) as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACC_512, code: "512000", label: "Banque", type: "5" },
      { id: ACC_706, code: "706000", label: "Loyers", type: "7" },
    ] as never);
    prismaMock.accountReview.findMany.mockResolvedValue(stored as never);

    const board = await getAccountReviewBoard(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(board.success).toBe(true);
    expect(board.data?.rows.map((row) => row.freshness)).toEqual(["MOVEMENTS_CHANGED", "MOVEMENTS_CHANGED"]);
    expect(board.data?.stats).toMatchObject({ reviewed: 0, toRevisit: 2, completionRate: 0 });
  });

  it("mouvements inchangés : la révision reste valable et la clôture passe ce contrôle", async () => {
    const stored = await validateBothAccounts(100);

    prismaMock.accountReview.findMany.mockResolvedValue(stored as never);
    prismaMock.accountReview.count.mockResolvedValue(0);

    const checklist = await getFiscalYearCloseChecklist(SOCIETY_ID, FISCAL_YEAR_ID);

    const reviews = checklist.data?.checks.find((check) => check.key === "reviews");
    expect(reviews).toMatchObject({ status: "PASS", detail: "Tous les comptes mouvementés sont revus" });
  });

  it("une ligne remplacée à montant égal suffit à rendre la révision « à revoir »", async () => {
    const stored = await validateBothAccounts(100);

    prismaMock.journalEntryLine.findMany.mockResolvedValue(linesFor(100, "entry-2") as never);
    prismaMock.accountReview.findMany.mockResolvedValue(stored as never);
    prismaMock.accountReview.count.mockResolvedValue(0);

    const checklist = await getFiscalYearCloseChecklist(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(checklist.data?.checks.find((check) => check.key === "reviews")?.status).toBe("BLOCKING");
  });

  it("refuse la validation si les mouvements ont changé depuis l'affichage", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue(FISCAL_YEAR as never);
    prismaMock.accountingAccount.findFirst.mockResolvedValue({ id: ACC_512 } as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue(linesFor(9800) as never);

    const result = await updateAccountReview(SOCIETY_ID, {
      fiscalYearId: FISCAL_YEAR_ID,
      accountId: ACC_512,
      status: "REVIEWED",
      movementsHash: "condense-des-mouvements-affiches-a-100",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/ont changé depuis l'affichage/);
    expect(prismaMock.accountReview.upsert).not.toHaveBeenCalled();
  });
});

describe("A162 — une révision ne se modifie plus après la clôture de l'exercice", () => {
  it("refuse la modification d'une révision d'un exercice clôturé, avec un message", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ ...FISCAL_YEAR, isClosed: true } as never);
    prismaMock.accountingAccount.findFirst.mockResolvedValue({ id: ACC_512 } as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue(linesFor(100) as never);
    prismaMock.$queryRaw.mockResolvedValue([{ isClosed: true, year: 2026 }] as never);

    const result = await updateAccountReview(SOCIETY_ID, {
      fiscalYearId: FISCAL_YEAR_ID,
      accountId: ACC_512,
      status: "ISSUE",
      note: "Écart à expliquer",
    });

    expect(result).toEqual({
      success: false,
      error: "L'exercice 2026 est clôturé : la révision des comptes n'est plus modifiable.",
    });
    expect(prismaMock.accountReview.upsert).not.toHaveBeenCalled();
  });

  it("le tableau indique l'exercice clôturé pour désactiver la modification à l'écran", async () => {
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ ...FISCAL_YEAR, isClosed: true } as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([] as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue([] as never);
    prismaMock.accountReview.findMany.mockResolvedValue([] as never);

    const board = await getAccountReviewBoard(SOCIETY_ID, FISCAL_YEAR_ID);

    expect(board.data?.fiscalYearClosed).toBe(true);
  });
});

describe("A163 — une note ne change ni le réviseur ni la date de révision", () => {
  const REVIEWED_AT = new Date("2026-11-02T09:00:00.000Z");

  function existingReviewedAccount() {
    prismaMock.fiscalYear.findFirst.mockResolvedValue(FISCAL_YEAR as never);
    prismaMock.accountingAccount.findFirst.mockResolvedValue({ id: ACC_512 } as never);
    prismaMock.journalEntryLine.findMany.mockResolvedValue(linesFor(100) as never);
    prismaMock.accountReview.findUnique.mockResolvedValue({
      status: "REVIEWED",
      note: "Rapprochement bancaire au 31/12 contrôlé",
      reviewedAt: REVIEWED_AT,
      reviewedById: "reviseur-initial",
    } as never);
    prismaMock.accountReview.upsert.mockResolvedValue({ id: "review-512" } as never);
  }

  it("enregistrer une note sur un compte révisé garde le réviseur et la date", async () => {
    existingReviewedAccount();
    // Un autre utilisateur (user-1, session de test) ajoute une observation.
    const result = await updateAccountReview(SOCIETY_ID, {
      fiscalYearId: FISCAL_YEAR_ID,
      accountId: ACC_512,
      note: "Relevé de décembre joint",
    });

    expect(result.success).toBe(true);
    const update = prismaMock.accountReview.upsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update.note).toBe("Relevé de décembre joint");
    expect(update.status).toBe("REVIEWED");
    expect(update).not.toHaveProperty("reviewedAt");
    expect(update).not.toHaveProperty("reviewedById");
    expect(update).not.toHaveProperty("reviewedFingerprint");
  });

  it("même renvoyée avec le statut « Revu », une note ne revalide pas le compte", async () => {
    existingReviewedAccount();
    const result = await updateAccountReview(SOCIETY_ID, {
      fiscalYearId: FISCAL_YEAR_ID,
      accountId: ACC_512,
      status: "REVIEWED",
      note: "Relevé de décembre joint",
    });

    expect(result.success).toBe(true);
    const update = prismaMock.accountReview.upsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update).not.toHaveProperty("reviewedAt");
    expect(update).not.toHaveProperty("reviewedById");
  });

  it("une revalidation explicite met à jour le réviseur, la date et l'empreinte", async () => {
    existingReviewedAccount();
    const result = await updateAccountReview(SOCIETY_ID, {
      fiscalYearId: FISCAL_YEAR_ID,
      accountId: ACC_512,
      status: "REVIEWED",
      revalidate: true,
    });

    expect(result.success).toBe(true);
    const update = prismaMock.accountReview.upsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update.reviewedById).toBe("user-1");
    expect((update.reviewedAt as Date).getTime()).toBeGreaterThan(REVIEWED_AT.getTime());
    expect(update.reviewedFingerprint).toMatchObject({ debitCents: 10000, lineCount: 1 });
    // La note existante est conservée quand elle n'est pas envoyée.
    expect(update.note).toBe("Rapprochement bancaire au 31/12 contrôlé");
  });
});

describe("A164 — l'enregistrement renvoie la ligne mise à jour", () => {
  it("une note sur un compte revu dont les mouvements ont changé renvoie l'état « à revoir »", async () => {
    const [stored512] = await validateBothAccounts(100);
    prismaMock.journalEntryLine.findMany.mockResolvedValue(linesFor(9800) as never);
    prismaMock.accountingAccount.findFirst.mockResolvedValue({ id: ACC_512 } as never);
    prismaMock.accountReview.findUnique.mockResolvedValue(stored512 as never);
    prismaMock.accountReview.upsert.mockResolvedValue({ id: "review-512" } as never);

    const result = await updateAccountReview(SOCIETY_ID, {
      fiscalYearId: FISCAL_YEAR_ID,
      accountId: ACC_512,
      note: "Écart de 9 700 € à expliquer",
    });

    expect(result.data).toEqual({
      accountId: ACC_512,
      status: "REVIEWED",
      note: "Écart de 9 700 € à expliquer",
      reviewedAt: stored512.reviewedAt,
      reviewedById: stored512.reviewedById,
      freshness: "MOVEMENTS_CHANGED",
    });
  });
});
