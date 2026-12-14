// @vitest-environment node
import { describe, expect, it } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { ForbiddenError } from "@/lib/permissions";
import {
  assertBuildingInSociety,
  assertLeasesInSociety,
  assertLotsInSociety,
  assertUsersMembersOfSociety,
} from "./society-ownership";

describe("society-ownership — contrôles anti-IDOR", () => {
  it("ne fait aucune requête pour un identifiant vide", async () => {
    await assertBuildingInSociety("society-1", null);
    await assertBuildingInSociety("society-1", "");
    await assertLotsInSociety("society-1", [undefined, null, ""]);
    expect(prismaMock.building.count).not.toHaveBeenCalled();
    expect(prismaMock.lot.count).not.toHaveBeenCalled();
  });

  it("refuse un immeuble d'une autre société", async () => {
    prismaMock.building.count.mockResolvedValue(0 as never);
    await expect(assertBuildingInSociety("society-1", "b-autre")).rejects.toBeInstanceOf(ForbiddenError);
    expect(prismaMock.building.count).toHaveBeenCalledWith({ where: { id: "b-autre", societyId: "society-1" } });
  });

  it("dédoublonne les lots et exige qu'ils appartiennent tous à la société", async () => {
    prismaMock.lot.count.mockResolvedValue(1 as never);
    await expect(assertLotsInSociety("society-1", ["lot-1", "lot-2", "lot-1"])).rejects.toThrow(
      "Lot introuvable dans cette société"
    );
    expect(prismaMock.lot.count).toHaveBeenCalledWith({
      where: { id: { in: ["lot-1", "lot-2"] }, building: { societyId: "society-1" } },
    });

    prismaMock.lot.count.mockResolvedValue(2 as never);
    await expect(assertLotsInSociety("society-1", ["lot-1", "lot-2"])).resolves.toBeUndefined();
  });

  it("refuse un bail d'une autre société", async () => {
    prismaMock.lease.count.mockResolvedValue(0 as never);
    await expect(assertLeasesInSociety("society-1", ["lease-autre"])).rejects.toThrow("Bail introuvable dans cette société");
  });

  it("accepte membres et propriétaire de la société, refuse les autres utilisateurs", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "membre" }] as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "proprio", proprietaire: { userId: "proprio-2" } } as never);

    await expect(assertUsersMembersOfSociety("society-1", ["membre", "proprio", "proprio-2"])).resolves.toBeUndefined();
    await expect(assertUsersMembersOfSociety("society-1", ["membre", "intrus"])).rejects.toThrow(
      "Utilisateur introuvable dans cette société"
    );
  });
});
