import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { createFixedAsset, postFixedAssetDepreciation } from "./fixed-asset";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const ASSET_ID = "clh3x2z4k0001qh8g7z1y2v3u";
const BUILDING_ID = "clh3x2z4k0002qh8g7z1y2v3v";
const ACCOUNT_213 = "clh3x2z4k0003qh8g7z1y2v3w";
const ACCOUNT_281 = "clh3x2z4k0004qh8g7z1y2v3x";
const ACCOUNT_681 = "clh3x2z4k0005qh8g7z1y2v3y";

const validInput = {
  name: "Rénovation toiture",
  category: "FACADE_TOITURE",
  buildingId: BUILDING_ID,
  assetAccountId: ACCOUNT_213,
  depreciationAccountId: ACCOUNT_281,
  expenseAccountId: ACCOUNT_681,
  acquisitionDate: new Date("2026-02-01"),
  serviceStartDate: new Date("2026-03-01"),
  depreciableBase: 12000,
  residualValue: 0,
  durationMonths: 24,
} as const;

describe("createFixedAsset", () => {
  it("retourne une erreur si l'utilisateur n'est pas authentifié", async () => {
    mockUnauthenticated();

    const result = await createFixedAsset(SOCIETY_ID, validInput);

    expect(result.success).toBe(false);
  });

  it("crée une immobilisation avec son plan d'amortissement", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
    prismaMock.accountingAccount.findMany.mockResolvedValue([
      { id: ACCOUNT_213, code: "213100", type: "2" },
      { id: ACCOUNT_281, code: "281310", type: "2" },
      { id: ACCOUNT_681, code: "681100", type: "6" },
    ] as never);
    prismaMock.fixedAsset.create.mockResolvedValue({ id: ASSET_ID } as never);

    const result = await createFixedAsset(SOCIETY_ID, validInput);

    expect(result.success).toBe(true);
    const createCall = prismaMock.fixedAsset.create.mock.calls[0][0];
    expect(createCall.data.depreciationLines?.create).toHaveLength(3);
    expect(createCall.data.category).toBe("FACADE_TOITURE");
  });
});

describe("postFixedAssetDepreciation", () => {
  it("génère l'écriture OD de dotation et marque la ligne comme comptabilisée", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fixedAsset.findFirst.mockResolvedValue({
      id: ASSET_ID,
      societyId: SOCIETY_ID,
      name: "Rénovation toiture",
      acquisitionDate: new Date("2026-01-01"),
      serviceStartDate: new Date("2026-01-01"),
      expenseAccountId: ACCOUNT_681,
      depreciationAccountId: ACCOUNT_281,
      expenseAccount: { id: ACCOUNT_681, code: "681100", label: "Dotations" },
      depreciationAccount: { id: ACCOUNT_281, code: "281310", label: "Amortissements" },
      depreciationLines: [
        {
          id: "line-1",
          fiscalYear: 2026,
          periodEnd: new Date("2026-12-31"),
          amount: 5000,
          status: "PLANNED",
        },
      ],
    } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
    // Un exercice fiscal ouvert couvre la date — requis depuis le durcissement
    // de requireOpenFiscalYearIdForDate pour JournalEntry.
    prismaMock.fiscalYear.findFirst.mockResolvedValue({ id: "fy-2026", isClosed: false } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-1" } as never);
    prismaMock.fixedAssetDepreciationLine.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.fixedAssetDepreciationLine.count.mockResolvedValue(1);

    const result = await postFixedAssetDepreciation(SOCIETY_ID, { fixedAssetId: ASSET_ID, fiscalYear: 2026 });

    expect(result.success).toBe(true);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          journalType: "OD",
          lines: expect.objectContaining({
            create: expect.arrayContaining([
              expect.objectContaining({ accountId: ACCOUNT_681, debit: 5000 }),
              expect.objectContaining({ accountId: ACCOUNT_281, credit: 5000 }),
            ]),
          }),
        }),
      })
    );
    expect(prismaMock.fixedAssetDepreciationLine.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "POSTED", journalEntryId: "entry-1" } })
    );
  });

  it("refuse explicitement si aucun exercice ouvert ne couvre la date de la dotation", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fixedAsset.findFirst.mockResolvedValue({
      id: ASSET_ID,
      societyId: SOCIETY_ID,
      name: "Rénovation toiture",
      acquisitionDate: new Date("2026-01-01"),
      serviceStartDate: new Date("2026-01-01"),
      expenseAccountId: ACCOUNT_681,
      depreciationAccountId: ACCOUNT_281,
      expenseAccount: { id: ACCOUNT_681, code: "681100", label: "Dotations" },
      depreciationAccount: { id: ACCOUNT_281, code: "281310", label: "Amortissements" },
      depreciationLines: [
        {
          id: "line-1",
          fiscalYear: 2026,
          periodEnd: new Date("2026-12-31"),
          amount: 5000,
          status: "PLANNED",
        },
      ],
    } as never);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
    // Aucun exercice fiscal ouvert à la date de la dotation : requireOpenFiscalYearIdForDate
    // doit throw NoOpenFiscalYearError, catché par l'action pour renvoyer un ActionResult explicite.
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);
    prismaMock.fixedAssetDepreciationLine.updateMany.mockResolvedValue({ count: 1 } as never);

    const result = await postFixedAssetDepreciation(SOCIETY_ID, {
      fixedAssetId: ASSET_ID,
      fiscalYear: 2026,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Aucun exercice fiscal/);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  const assetWithLine = (line: Record<string, unknown>) => ({
    id: ASSET_ID,
    societyId: SOCIETY_ID,
    name: "Rénovation toiture",
    acquisitionDate: new Date("2026-01-01"),
    serviceStartDate: new Date("2026-01-01"),
    expenseAccountId: ACCOUNT_681,
    depreciationAccountId: ACCOUNT_281,
    expenseAccount: { id: ACCOUNT_681, code: "681100", label: "Dotations" },
    depreciationAccount: { id: ACCOUNT_281, code: "281310", label: "Amortissements" },
    depreciationLines: [{ id: "line-1", fiscalYear: 2026, amount: 5000, status: "PLANNED", ...line }],
  });

  it("une dotation du 31/12/2026 à 23:59:59 UTC entre dans l'exercice clos au 31/12/2026 à 00:00 UTC (A117)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fixedAsset.findFirst.mockResolvedValue(
      assetWithLine({ periodEnd: new Date("2026-12-31T23:59:59.000Z") }) as never
    );
    // Exercice 2026 stocké du 01/01/2026 00:00 UTC au 31/12/2026 00:00 UTC :
    // la requête reçoit le filtre réel de fiscalYearCoversDateWhere.
    const fiscalYear = {
      id: "fy-2026",
      isClosed: false,
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      endDate: new Date("2026-12-31T00:00:00.000Z"),
    };
    prismaMock.fiscalYear.findFirst.mockImplementation(((args: {
      where: { startDate: { lt: Date }; endDate: { gte: Date } };
    }) =>
      Promise.resolve(
        fiscalYear.startDate < args.where.startDate.lt && fiscalYear.endDate >= args.where.endDate.gte
          ? { id: fiscalYear.id, isClosed: false }
          : null
      )) as never);
    prismaMock.fixedAssetDepreciationLine.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-1" } as never);
    prismaMock.fixedAssetDepreciationLine.count.mockResolvedValue(0);

    const result = await postFixedAssetDepreciation(SOCIETY_ID, { fixedAssetId: ASSET_ID, fiscalYear: 2026 });

    expect(result).toEqual({ success: true, data: { journalEntryIds: ["entry-1"] } });
    const entryData = prismaMock.journalEntry.create.mock.calls[0][0].data;
    expect(entryData.fiscalYearId).toBe("fy-2026");
    expect((entryData.entryDate as Date).toISOString()).toBe("2026-12-31T00:00:00.000Z");
  });

  it("le refus faute d'exercice annonce le jour civil de la dotation, pas le lendemain (A117)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fixedAsset.findFirst.mockResolvedValue(
      assetWithLine({ periodEnd: new Date("2026-12-31T23:59:59.999Z") }) as never
    );
    prismaMock.fiscalYear.findFirst.mockResolvedValue(null);
    prismaMock.fixedAssetDepreciationLine.updateMany.mockResolvedValue({ count: 1 } as never);

    const result = await postFixedAssetDepreciation(SOCIETY_ID, { fixedAssetId: ASSET_ID, fiscalYear: 2026 });

    expect(result.success).toBe(false);
    expect(result.error).toContain("31/12/2026");
    expect(result.error).not.toContain("01/01/2027");
  });

  it("réserve la dotation (updateMany status PLANNED) avant de créer l'écriture ; une seconde demande ne crée rien (A119)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fixedAsset.findFirst.mockResolvedValue(
      assetWithLine({ periodEnd: new Date("2026-12-31T23:59:59.999Z") }) as never
    );
    // La demande simultanée a déjà comptabilisé la dotation : plus rien à réserver.
    prismaMock.fixedAssetDepreciationLine.updateMany.mockResolvedValue({ count: 0 } as never);

    const result = await postFixedAssetDepreciation(SOCIETY_ID, { fixedAssetId: ASSET_ID, fiscalYear: 2026 });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/vient d'être comptabilisée/);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.fixedAssetDepreciationLine.updateMany).toHaveBeenCalledWith({
      where: {
        id: "line-1",
        OR: [{ status: "PLANNED" }, { status: "POSTED", journalEntryId: null }],
      },
      data: { status: "POSTED" },
    });
  });

  it("deux comptabilisations simultanées de la même dotation ne créent qu'une écriture (A119)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fixedAsset.findFirst.mockResolvedValue(
      assetWithLine({ periodEnd: new Date("2026-12-31T23:59:59.999Z") }) as never
    );
    // Ligne partagée : le premier updateMany conditionnel la fait passer à POSTED.
    let status = "PLANNED";
    prismaMock.fixedAssetDepreciationLine.updateMany.mockImplementation((async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (status !== "PLANNED") return { count: 0 };
      status = "POSTED";
      return { count: 1 };
    }) as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-1" } as never);
    prismaMock.fixedAssetDepreciationLine.count.mockResolvedValue(0);

    const results = await Promise.all([
      postFixedAssetDepreciation(SOCIETY_ID, { fixedAssetId: ASSET_ID, fiscalYear: 2026 }),
      postFixedAssetDepreciation(SOCIETY_ID, { fixedAssetId: ASSET_ID, fiscalYear: 2026 }),
    ]);

    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(prismaMock.journalEntry.create).toHaveBeenCalledTimes(1);
  });

  it("régénère une dotation « POSTED » dont l'écriture a été supprimée (A118)", async () => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    prismaMock.fixedAsset.findFirst.mockResolvedValue(
      assetWithLine({ periodEnd: new Date("2026-12-31T23:59:59.999Z"), status: "POSTED", journalEntryId: null }) as never
    );
    prismaMock.fixedAssetDepreciationLine.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "entry-2" } as never);
    prismaMock.fixedAssetDepreciationLine.count.mockResolvedValue(0);

    const result = await postFixedAssetDepreciation(SOCIETY_ID, { fixedAssetId: ASSET_ID, fiscalYear: 2026 });

    expect(result.success).toBe(true);
    const findArgs = prismaMock.fixedAsset.findFirst.mock.calls[0][0] as {
      include: { depreciationLines: { where: Record<string, unknown> } };
    };
    expect(findArgs.include.depreciationLines.where).toEqual({
      fiscalYear: 2026,
      OR: [{ status: "PLANNED" }, { status: "POSTED", journalEntryId: null }],
    });
    expect(prismaMock.fixedAssetDepreciationLine.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "POSTED", journalEntryId: "entry-2" } })
    );
  });
});
