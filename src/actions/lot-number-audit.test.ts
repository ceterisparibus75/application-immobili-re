/**
 * A240 (audit Codex du 16/12/2026) : un numéro de lot est unique dans son
 * immeuble sans tenir compte de la casse ni des espaces — en base comme dans
 * le fichier importé, et à la création ou la modification d'un lot.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { UserRole } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));

import { importEntities } from "./import-bulk";
import { createLot, updateLot } from "./lot";
import { getLotQuota } from "@/lib/plan-limits";

const SOCIETY_ID = "society-1";
const BUILDING_ID = "clh3x2z4k0000qh8g7z1y2v3a";
const LOT_A1 = "clh3x2z4k0000qh8g7z1y2va1";
const LOT_B2 = "clh3x2z4k0000qh8g7z1y2vb2";

type LotRow = { id: string; buildingId: string; number: string };

/** Lots en base ; `findFirst` reproduit la comparaison exacte de PostgreSQL. */
function lotsInBase(lots: LotRow[]) {
  prismaMock.lot.findFirst.mockImplementation((async (args: { where: Record<string, unknown> }) => {
    const w = args.where as { id?: string; buildingId?: string; number?: string | { equals: string; mode?: string } };
    return (
      lots.find((l) => {
        if (w.id && l.id !== w.id) return false;
        if (w.buildingId && l.buildingId !== w.buildingId) return false;
        if (typeof w.number === "string" && l.number !== w.number) return false;
        if (w.number && typeof w.number === "object") {
          const eq = w.number.mode === "insensitive" ? l.number.toLowerCase() === w.number.equals.toLowerCase() : l.number === w.number.equals;
          if (!eq) return false;
        }
        return true;
      }) ?? null
    );
  }) as never);
  prismaMock.lot.findMany.mockImplementation((async (args: { where: { buildingId?: string } }) =>
    lots.filter((l) => !args.where.buildingId || l.buildingId === args.where.buildingId)) as never);
  prismaMock.lot.create.mockImplementation((async (args: { data: { number: string; buildingId: string } }) => {
    const lot = { id: `new-${lots.length}`, buildingId: args.data.buildingId, number: args.data.number };
    lots.push(lot);
    return lot;
  }) as never);
}

beforeEach(() => {
  mockAuthSession(UserRole.ADMIN_SOCIETE, SOCIETY_ID);
  vi.mocked(getLotQuota).mockResolvedValue({ limited: false });
  prismaMock.building.findFirst.mockResolvedValue({ id: BUILDING_ID } as never);
});

describe("import en masse des lots (A240)", () => {
  it("« A1 » importé alors que « a1 » existe dans l'immeuble : refusé", async () => {
    lotsInBase([{ id: LOT_A1, buildingId: BUILDING_ID, number: "a1" }]);
    const r = await importEntities(SOCIETY_ID, "lots", [
      { reference: "A1", type: "BUREAUX", surface: "50", buildingId: BUILDING_ID },
    ]);
    expect(r.data?.imported).toBe(0);
    expect(r.data?.errors[0].message).toMatch(/existe déjà/);
    expect(prismaMock.lot.create).not.toHaveBeenCalled();
  });

  it("« a1 » puis « A 1 » dans le même fichier : la seconde ligne est refusée", async () => {
    lotsInBase([]);
    const r = await importEntities(SOCIETY_ID, "lots", [
      { reference: "a1", type: "BUREAUX", surface: "50", buildingId: BUILDING_ID },
      { reference: "A 1", type: "BUREAUX", surface: "50", buildingId: BUILDING_ID },
    ]);
    expect(r.data?.imported).toBe(1);
    expect(r.data?.errors).toEqual([{ row: 3, message: expect.stringMatching(/dupliqué dans le fichier/) }]);
  });
});

describe("création et modification d'un lot (A240)", () => {
  const input = { buildingId: BUILDING_ID, number: "A1", lotType: "BUREAUX" as const, area: 50, status: "VACANT" as const };

  it("createLot : « A1 » refusé si « a1 » existe", async () => {
    lotsInBase([{ id: LOT_A1, buildingId: BUILDING_ID, number: "a1" }]);
    const r = await createLot(SOCIETY_ID, input);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/existe déjà/);
  });

  it("createLot : numéro enregistré sans espaces de bord", async () => {
    lotsInBase([]);
    const r = await createLot(SOCIETY_ID, { ...input, number: "  B 12 " });
    expect(r.success).toBe(true);
    expect(prismaMock.lot.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ number: "B 12" }) }));
  });

  it("updateLot : renommer « b2 » en « A1 » refusé si « a1 » existe", async () => {
    lotsInBase([
      { id: LOT_A1, buildingId: BUILDING_ID, number: "a1" },
      { id: LOT_B2, buildingId: BUILDING_ID, number: "b2" },
    ]);
    const r = await updateLot(SOCIETY_ID, { id: LOT_B2, number: "A1" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/existe déjà/);
    expect(prismaMock.lot.update).not.toHaveBeenCalled();
  });
});
