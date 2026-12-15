import { describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { releaseDepreciationLinesForEntries } from "./fixed-asset-depreciation";

describe("releaseDepreciationLinesForEntries (A118)", () => {
  it("remet la dotation à PLANNED, détache l'écriture et repasse l'immobilisation à ACTIVE", async () => {
    prismaMock.fixedAssetDepreciationLine.findMany.mockResolvedValue([
      { id: "line-2026", fixedAssetId: "asset-1" },
    ] as never);

    const released = await releaseDepreciationLinesForEntries(prismaMock, ["entry-1"]);

    expect(released).toBe(1);
    expect(prismaMock.fixedAssetDepreciationLine.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["line-2026"] } },
      data: { status: "PLANNED", journalEntryId: null },
    });
    expect(prismaMock.fixedAsset.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["asset-1"] }, status: "FULLY_DEPRECIATED" },
      data: { status: "ACTIVE" },
    });
  });

  it("ne touche à rien si l'écriture n'est liée à aucune dotation", async () => {
    prismaMock.fixedAssetDepreciationLine.findMany.mockResolvedValue([] as never);

    expect(await releaseDepreciationLinesForEntries(prismaMock, ["entry-1"])).toBe(0);
    expect(prismaMock.fixedAssetDepreciationLine.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.fixedAsset.updateMany).not.toHaveBeenCalled();
  });
});
