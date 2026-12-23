/// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { buildMembership } from "@/test/factories";
import { UserRole } from "@/generated/prisma/client";
import { MODULES, getDefaultPermissions, ForbiddenError } from "./permissions";
import { requireSocietyActionContext } from "./action-society";
import { getOptionalAccessibleActiveSocietyId } from "./active-society";
import { requireActiveSocietyRouteContext } from "./api-society";

vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "user-1" } }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "society-1" }) }),
}));

// Même identité, même société et même opération quel que soit le transport.
// Les valeurs métier de la grille sont testées dans permissions-shared.test.ts.
describe.each(Object.values(UserRole))("Politique commune pour %s", (role) => {
  it.each(MODULES)("respecte les trois droits du module %s", async (module) => {
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership(role));
    const context = { userId: "user-1", societyId: "society-1" };
    for (const permission of ["read", "write", "delete"] as const) {
      const access = { module, permission };
      const api = await requireActiveSocietyRouteContext({ access });
      const active = await getOptionalAccessibleActiveSocietyId(context.userId, access);
      const action = requireSocietyActionContext(context.societyId, access);
      if (getDefaultPermissions(role)[module].includes(permission)) {
        expect(active).toBe(context.societyId);
        expect(api).toEqual(context);
        await expect(action).resolves.toEqual(context);
      } else {
        expect(active).toBeNull();
        expect(api).toMatchObject({ status: 403 });
        await expect(action).rejects.toThrow(ForbiddenError);
      }
    }
  });
});

describe.each(MODULES)("Droits personnalisés du module %s", (module) => {
  it.each(["read", "write", "delete"] as const)("isole %s entre deux sociétés", async (permission) => {
    prismaMock.society.findUnique.mockResolvedValue(null);
    const access = { module, permission };
    const grant = buildMembership(UserRole.ADMIN_SOCIETE, {
      societyId: "society-1", modulePermissions: { [module]: [permission] },
    });
    const deny = buildMembership(UserRole.ADMIN_SOCIETE, {
      societyId: "society-2", modulePermissions: { [module]: [] },
    });
    prismaMock.userSociety.findUnique.mockImplementation((async ({ where }: {
      where: { userId_societyId: { userId: string; societyId: string } };
    }) => {
      const key = where.userId_societyId;
      if (key.userId !== "user-1") return null;
      return [grant, deny].find(row => row.societyId === key.societyId) ?? null;
    }) as never);

    const source = { userId: "user-1", societyId: "society-1" };
    await expect(requireSocietyActionContext(source.societyId, access)).resolves.toEqual(source);
    await expect(requireActiveSocietyRouteContext({ access })).resolves.toEqual(source);
    for (const societyId of ["society-2", "sans-adhesion"]) {
      await expect(requireSocietyActionContext(societyId, access)).rejects.toThrow(ForbiddenError);
      await expect(requireActiveSocietyRouteContext({ societyId, access })).resolves.toMatchObject({ status: 403 });
    }
  });
});

describe("Décision obligatoire et opérations combinées", () => {
  it("refuse avant le traitement si une lecture associée est retirée", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership(UserRole.ADMIN_SOCIETE, {
      modulePermissions: { dashboard: ["read"], baux: ["read"], locataires: [] },
    }));
    const response = await requireActiveSocietyRouteContext({
      access: { module: "dashboard", permission: "read" }, alsoRead: ["baux", "locataires"],
    });
    expect(response).toMatchObject({ status: 403 });
  });

  it("refuse une règle manquante même pour un propriétaire", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "user-1" } as never);
    // @ts-expect-error Le contrat exige une permission explicite.
    await expect(requireSocietyActionContext("society-1")).rejects.toThrow(ForbiddenError);
    // @ts-expect-error Une chaîne de rôle seule n'est pas une règle d'opération.
    await expect(requireSocietyActionContext("society-1", "LECTURE")).rejects.toThrow(ForbiddenError);
    // @ts-expect-error Le rôle seul ne suffit pas non plus pour une route.
    await expect(requireActiveSocietyRouteContext({ minRole: "LECTURE" })).resolves.toMatchObject({ status: 403 });
  });
});

it.each(["read", ["read"], { baux: "read" }, { baux: ["read", "unknown"] }].map(value => ({ value })))(
  "refuse une personnalisation mal formée sans rétablir les droits du rôle (%j)",
  async ({ value: modulePermissions }) => {
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership(UserRole.ADMIN_SOCIETE, {
      modulePermissions,
    }));
    const access = { module: "baux", permission: "read" } as const;
    await expect(requireSocietyActionContext("society-1", access)).rejects.toThrow(ForbiddenError);
    await expect(requireActiveSocietyRouteContext({ access })).resolves.toMatchObject({ status: 403 });
  },
);
