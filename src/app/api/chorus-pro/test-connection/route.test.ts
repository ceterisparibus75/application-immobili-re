/// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { buildMembership } from "@/test/factories";
import { getPisteToken, isPisteConfigured } from "@/lib/piste";
import { GET } from "./route";

const active = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => ({ get: active }) }));
vi.mock("@/lib/auth-session", () => ({ getFullSession: async () => ({ user: { id: "user-1" } }) }));
vi.mock("@/lib/piste", () => ({ isPisteConfigured: vi.fn(), getPisteToken: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  active.mockReturnValue({ value: "society-1" });
  prismaMock.society.findUnique.mockResolvedValue(null);
  vi.mocked(isPisteConfigured).mockReturnValue(true);
  vi.mocked(getPisteToken).mockResolvedValue("test");
});

it("exige une société active avant de consulter PISTE", async () => {
  active.mockReturnValue(undefined);
  expect((await GET()).status).toBe(400);
  expect(isPisteConfigured).not.toHaveBeenCalled();
  expect(getPisteToken).not.toHaveBeenCalled();
});

it.each([null, buildMembership("GESTIONNAIRE"), buildMembership("ADMIN_SOCIETE", {
  modulePermissions: { parametres: ["read"] },
})])("refuse les droits insuffisants avant OAuth", async (membership) => {
  prismaMock.userSociety.findUnique.mockResolvedValue(membership);
  expect((await GET()).status).toBe(403);
  expect(isPisteConfigured).not.toHaveBeenCalled();
  expect(getPisteToken).not.toHaveBeenCalled();
});

it("permet le test administrateur sans métadonnées techniques", async () => {
  prismaMock.userSociety.findUnique.mockResolvedValue(buildMembership("ADMIN_SOCIETE"));
  expect(await (await GET()).json()).toEqual({ ok: true });
  expect(getPisteToken).toHaveBeenCalledOnce();
});
