import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

const { requireSocietyActionContext } = vi.hoisted(() => ({
  requireSocietyActionContext: vi.fn(),
}));
vi.mock("@/lib/action-society", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/action-society")>();
  return { ...actual, requireSocietyActionContext };
});

import { setAllocationKey, getOrCreateAllocationKey, deleteAllocationKey } from "./allocation-key";
import { createAuditLog } from "@/lib/audit";

const baseCategory = {
  id: "cat-1",
  societyId: "soc-1",
  buildingId: "building-1",
  name: "Eau",
  allocationMethod: "PERSONNALISE",
  nature: "RECUPERABLE",
  recoverableRate: 100,
  isGlobal: false,
  allocationKeys: [],
};

const baseLots = [
  { id: "lot-1", number: "A1", area: 50, commonShares: 200 },
  { id: "lot-2", number: "A2", area: 50, commonShares: 300 },
];

const existingKey = {
  id: "key-1",
  categoryId: "cat-1",
  method: "PERSONNALISE",
  category: { buildingId: "building-1" },
  entries: [
    { id: "entry-1", allocationKeyId: "key-1", lotId: "lot-1", percentage: 40, lot: { id: "lot-1", number: "A1", area: 50 } },
    { id: "entry-2", allocationKeyId: "key-1", lotId: "lot-2", percentage: 60, lot: { id: "lot-2", number: "A2", area: 50 } },
  ],
};

describe("setAllocationKey", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSocietyActionContext.mockResolvedValue({ userId: "user-1" });
    prismaMock.chargeCategory.findFirst.mockResolvedValue(baseCategory as never);
    prismaMock.$transaction.mockImplementation(async (fn) => fn(prismaMock));
    prismaMock.allocationKey.findFirst.mockResolvedValue(existingKey as never);
    prismaMock.allocationKey.update.mockResolvedValue(existingKey as never);
    prismaMock.allocationKey.create.mockResolvedValue(existingKey as never);
    prismaMock.allocationKeyEntry.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.allocationKeyEntry.createMany.mockResolvedValue({ count: 2 });
    prismaMock.lot.findMany.mockImplementation(((a: { where: { id: { in: string[] } } }) =>
      Promise.resolve(a.where.id.in.map((id) => ({ id })))) as never);
  });

  it("retourne une erreur si l'auth echoue", async () => {
    requireSocietyActionContext.mockRejectedValue(new Error("Acces refuse"));
    const result = await setAllocationKey("soc-1", {
      categoryId: "cat-1",
      entries: [{ lotId: "lot-1", percentage: 100 }],
    });
    expect(result.success).toBe(false);
  });

  it("retourne une erreur si la categorie est introuvable", async () => {
    prismaMock.chargeCategory.findFirst.mockResolvedValue(null);
    const result = await setAllocationKey("soc-1", {
      categoryId: "cat-1",
      entries: [{ lotId: "lot-1", percentage: 100 }],
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("introuvable");
  });

  it("retourne une erreur si la somme des pourcentages n'est pas 100", async () => {
    const result = await setAllocationKey("soc-1", {
      categoryId: "cat-1",
      entries: [
        { lotId: "lot-1", percentage: 40 },
        { lotId: "lot-2", percentage: 40 },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("100");
  });

  it("A95 — refuse 50,2 % + 50,2 % (acceptés auparavant à 0,5 point près)", async () => {
    const result = await setAllocationKey("soc-1", {
      categoryId: "cat-1",
      entries: [
        { lotId: "lot-1", percentage: 50.2 },
        { lotId: "lot-2", percentage: 50.2 },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("100,4 %");
    expect(result.error).toContain("Normaliser");
    expect(prismaMock.allocationKeyEntry.createMany).not.toHaveBeenCalled();
  });

  it("A95 — accepte 33,33 + 33,33 + 33,34 (somme exacte à 0,01 point près)", async () => {
    const result = await setAllocationKey("soc-1", {
      categoryId: "cat-1",
      entries: [
        { lotId: "lot-1", percentage: 33.33 },
        { lotId: "lot-2", percentage: 33.33 },
        { lotId: "lot-3", percentage: 33.34 },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("cree ou met a jour la cle de repartition avec succes", async () => {
    const result = await setAllocationKey("soc-1", {
      categoryId: "cat-1",
      entries: [
        { lotId: "lot-1", percentage: 40 },
        { lotId: "lot-2", percentage: 60 },
      ],
    });
    expect(result.success).toBe(true);
    expect(prismaMock.allocationKey.update).toHaveBeenCalledWith({
      where: { id: "key-1" },
      data: { method: "PERSONNALISE" },
    });
    expect(prismaMock.allocationKeyEntry.deleteMany).toHaveBeenCalled();
    expect(prismaMock.allocationKeyEntry.createMany).toHaveBeenCalled();
  });

  it("cree la cle de repartition si elle n'existe pas encore", async () => {
    prismaMock.allocationKey.findFirst.mockResolvedValue(null);

    const result = await setAllocationKey("soc-1", {
      categoryId: "cat-1",
      entries: [
        { lotId: "lot-1", percentage: 40 },
        { lotId: "lot-2", percentage: 60 },
      ],
    });

    expect(result.success).toBe(true);
    expect(prismaMock.allocationKey.create).toHaveBeenCalledWith({
      data: { categoryId: "cat-1", method: "PERSONNALISE" },
    });
  });

  it("cree un audit log SET_ALLOCATION_KEY", async () => {
    await setAllocationKey("soc-1", {
      categoryId: "cat-1",
      entries: [
        { lotId: "lot-1", percentage: 40 },
        { lotId: "lot-2", percentage: 60 },
      ],
    });
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ event: "SET_ALLOCATION_KEY" }),
      })
    );
  });
});

describe("getOrCreateAllocationKey", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSocietyActionContext.mockResolvedValue({ userId: "user-1" });
    prismaMock.chargeCategory.findFirst.mockResolvedValue(baseCategory as never);
  });

  it("retourne la cle existante si elle existe", async () => {
    prismaMock.allocationKey.findFirst.mockResolvedValue(existingKey as never);
    prismaMock.lot.findMany.mockResolvedValue(baseLots as never);
    const result = await getOrCreateAllocationKey("soc-1", "cat-1");
    expect(result.success).toBe(true);
    expect(result.data?.entries).toHaveLength(2);
    expect(result.data?.entries.map((e) => [e.percentage, e.isNew])).toEqual([[40, false], [60, false]]);
  });

  it("A96 — liste le lot C ajouté depuis à l'immeuble, à 0 % et marqué « nouveau »", async () => {
    prismaMock.allocationKey.findFirst.mockResolvedValue(existingKey as never);
    prismaMock.lot.findMany.mockResolvedValue([...baseLots, { id: "lot-3", number: "C", area: 30, commonShares: 0 }] as never);
    const result = await getOrCreateAllocationKey("soc-1", "cat-1");
    expect(result.success).toBe(true);
    expect(result.data?.entries).toHaveLength(3);
    expect(result.data?.entries[2]).toEqual({ lotId: "lot-3", lotNumber: "C", lotArea: 30, percentage: 0, isNew: true });
  });

  it("retourne une liste vide si aucune cle n'existe", async () => {
    prismaMock.allocationKey.findFirst.mockResolvedValue(null);
    prismaMock.lot.findMany.mockResolvedValue(baseLots as never);
    const result = await getOrCreateAllocationKey("soc-1", "cat-1");
    expect(result.success).toBe(true);
    expect(result.data?.entries).toHaveLength(2);
    expect(result.data?.entries[0]?.percentage).toBe(0);
  });
});

describe("deleteAllocationKey", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSocietyActionContext.mockResolvedValue({ userId: "user-1" });
    prismaMock.chargeCategory.findFirst.mockResolvedValue(baseCategory as never);
    prismaMock.allocationKey.deleteMany.mockResolvedValue({ count: 1 });
  });

  it("supprime la cle de repartition et retourne success", async () => {
    const result = await deleteAllocationKey("soc-1", "cat-1");
    expect(result.success).toBe(true);
    expect(prismaMock.allocationKey.deleteMany).toHaveBeenCalledWith({
      where: { categoryId: "cat-1", category: { societyId: "soc-1" } },
    });
  });
});


describe("clés de répartition — cloisonnement entre sociétés", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSocietyActionContext.mockResolvedValue({ userId: "user-1" });
    prismaMock.$transaction.mockImplementation(async (fn) => fn(prismaMock));
  });

  it("deleteAllocationKey s'arrête si la catégorie n'appartient pas à la société", async () => {
    prismaMock.chargeCategory.findFirst.mockResolvedValue(null);
    const result = await deleteAllocationKey("soc-1", "cat-foreign");
    expect(result).toEqual({ success: false, error: "Categorie introuvable" });
    expect(prismaMock.allocationKey.deleteMany).not.toHaveBeenCalled();
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("getOrCreateAllocationKey ne lit pas la clé d'une catégorie étrangère", async () => {
    prismaMock.chargeCategory.findFirst.mockResolvedValue(null);
    prismaMock.allocationKey.findFirst.mockResolvedValue(existingKey as never);
    const result = await getOrCreateAllocationKey("soc-1", "cat-foreign");
    expect(result.success).toBe(false);
    expect(prismaMock.chargeCategory.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "cat-foreign", societyId: "soc-1" } })
    );
    expect(prismaMock.allocationKey.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.lot.findMany).not.toHaveBeenCalled();
  });

  it("setAllocationKey refuse un lot hors de l'immeuble de la catégorie", async () => {
    prismaMock.chargeCategory.findFirst.mockResolvedValue(baseCategory as never);
    prismaMock.lot.findMany.mockResolvedValue([{ id: "lot-1" }] as never);
    const result = await setAllocationKey("soc-1", {
      categoryId: "cat-1",
      entries: [
        { lotId: "lot-1", percentage: 50 },
        { lotId: "lot-foreign", percentage: 50 },
      ],
    });
    expect(result.success).toBe(false);
    expect(prismaMock.lot.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["lot-1", "lot-foreign"] }, buildingId: "building-1" },
      })
    );
    expect(prismaMock.allocationKeyEntry.createMany).not.toHaveBeenCalled();
  });

  it("setAllocationKey refuse un lot en double", async () => {
    prismaMock.chargeCategory.findFirst.mockResolvedValue(baseCategory as never);
    const result = await setAllocationKey("soc-1", {
      categoryId: "cat-1",
      entries: [
        { lotId: "lot-1", percentage: 50 },
        { lotId: "lot-1", percentage: 50 },
      ],
    });
    expect(result.success).toBe(false);
    expect(prismaMock.allocationKeyEntry.createMany).not.toHaveBeenCalled();
  });
});
