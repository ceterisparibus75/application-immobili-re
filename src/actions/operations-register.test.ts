import { beforeEach, expect, it, vi } from "vitest";
import { registerOperation } from "./operations-register";
import { operationScope } from "@/lib/operation-scope";

const mocks = vi.hoisted(() => ({
  userId: "alice",
  active: "atlas",
  member: vi.fn(),
  latest: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/lib/action-auth", () => ({
  requireAuthenticatedActionContext: async () => ({ userId: mocks.userId }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => name === "active-society-id" ? { value: mocks.active } : undefined }),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    userSociety: { findFirst: mocks.member },
    appSetting: { findFirst: mocks.latest, createMany: mocks.save },
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const original = { userId: "alice", societyId: "atlas" };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.active = original.societyId;
  mocks.userId = original.userId;
  mocks.member.mockResolvedValue({ society: { name: "Atlas" } });
});

it("réserve la lecture et la déclaration au rôle actif dans cette société", async () => {
  mocks.member.mockResolvedValue(null);
  expect(await operationScope()).toBeNull();
  expect(mocks.member).toHaveBeenCalledWith(expect.objectContaining({
    where: { ...original, role: "SUPER_ADMIN", user: { isActive: true }, society: { isActive: true } },
  }));
  await expect(registerOperation(original, new FormData())).rejects.toThrow("accès refusé");
  expect(mocks.latest).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});

it.each([["alice", "boreal"], ["bob", "atlas"], ["alice", ""]])(
  "refuse le formulaire et la confirmation périmés pour %s dans %s", async (user, society) => {
    mocks.userId = user;
    mocks.active = society;
    for (const previous of [undefined, "ancienne"]) {
      await expect(registerOperation(original, new FormData(), previous)).rejects.toThrow("Contexte modifié");
    }
    expect(mocks.latest).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  },
);

it("sépare les préfixes des sociétés même pour des noms proches et exclut le journal global", async () => {
  const first = await operationScope();
  mocks.active = "atlas-2";
  const second = await operationScope();
  expect(first?.prefix).toMatch(/^ops-log:v2:/);
  expect(second!.prefix.startsWith(first!.prefix)).toBe(false);
});
