import { beforeEach, describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { findForeignDocumentEntity } from "./document-entity-scope";

describe("findForeignDocumentEntity", () => {
  beforeEach(() => {
    prismaMock.building.findFirst.mockResolvedValue({ id: "b-1" } as never);
    prismaMock.lot.findFirst.mockResolvedValue({ id: "l-1" } as never);
    prismaMock.lease.findFirst.mockResolvedValue({ id: "le-1" } as never);
    prismaMock.tenant.findFirst.mockResolvedValue({ id: "t-1" } as never);
  });

  it("ne requête rien sans identifiant", async () => {
    expect(await findForeignDocumentEntity("soc-1", {})).toBeNull();
    expect(prismaMock.building.findFirst).not.toHaveBeenCalled();
  });

  it("accepte des entités de la société", async () => {
    expect(
      await findForeignDocumentEntity("soc-1", { buildingId: "b-1", lotId: "l-1", leaseId: "le-1", tenantId: "t-1" })
    ).toBeNull();
    expect(prismaMock.lot.findFirst).toHaveBeenCalledWith({
      where: { id: "l-1", building: { societyId: "soc-1" } },
      select: { id: true },
    });
    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith({
      where: { id: "t-1", societyId: "soc-1" },
      select: { id: true },
    });
  });

  it.each([
    ["building", "immeuble", { buildingId: "b-x" }],
    ["lot", "lot", { lotId: "l-x" }],
    ["lease", "bail", { leaseId: "le-x" }],
    ["tenant", "locataire", { tenantId: "t-x" }],
  ] as const)("signale un %s d'une autre société", async (model, label, ids) => {
    prismaMock[model].findFirst.mockResolvedValue(null as never);
    expect(await findForeignDocumentEntity("soc-1", ids)).toBe(label);
  });
});
