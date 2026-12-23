/// @vitest-environment node
import { describe, expect, it } from "vitest";
import { utilisateursVisiblesPourAdmin } from "@/lib/admin-user-visibility";
import { prismaMock } from "./mocks/prisma";

const roles = ["LECTURE", "COMPTABLE", "GESTIONNAIRE", "ADMIN_SOCIETE", "SUPER_ADMIN"] as const;

describe.each(roles)("Annuaire administrateur, rôle %s chez Atlas", atlas => {
  it.each(roles)("combine les équipes avec le rôle %s chez Boréal", async boreal => {
    const rows = [
      { societyId: "Atlas", userId: "Lou", role: atlas },
      { societyId: "Boreal", userId: "Lou", role: boreal },
      { societyId: "Atlas", userId: "Camille", role: "COMPTABLE" },
      { societyId: "Boreal", userId: "Noé", role: "GESTIONNAIRE" },
      { societyId: "Atlas", userId: "Alex", role: "LECTURE" },
      { societyId: "Boreal", userId: "Alex", role: "LECTURE" },
      { societyId: "Corail", userId: "Morgan", role: "ADMIN_SOCIETE" },
    ];
    type Filters = { userId?: string; role?: { in: string[] }; societyId?: { in: string[] } };
    prismaMock.userSociety.findMany.mockImplementation((async ({ where }: { where: Filters }) =>
      rows.filter(row => (!where.userId || row.userId === where.userId) &&
        (!where.role || where.role.in.includes(row.role)) &&
        (!where.societyId || where.societyId.in.includes(row.societyId)))) as never);
    const visible = await utilisateursVisiblesPourAdmin("Lou");
    if (atlas === "SUPER_ADMIN" || boreal === "SUPER_ADMIN") {
      expect(visible).toBe("tous");
    } else {
      const expected = new Set([
        ...(atlas === "ADMIN_SOCIETE" ? ["Lou", "Camille", "Alex"] : []),
        ...(boreal === "ADMIN_SOCIETE" ? ["Lou", "Noé", "Alex"] : []),
      ]);
      expect(visible).toEqual(expected);
    }
  });
});
