// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";
import { ACTIVE_SOCIETY_COOKIE, ACTIVE_SOCIETY_COOKIE_OPTIONS } from "@/lib/active-society-cookie";
import { GET } from "./route";

const fx = vi.hoisted(() => ({ set: vi.fn(), get: vi.fn(), authorize: vi.fn(), consume: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: fx.set, get: fx.get }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));
vi.mock("@/lib/api-auth", () => ({ requireAuthenticatedRouteContext: async () => ({ userId: "user" }) }));
vi.mock("@/lib/permissions", () => ({ requireSocietyAccess: fx.authorize }));
vi.mock("@/lib/powens-state", () => ({ consumePowensState: fx.consume }));

function callback() {
  return GET(new NextRequest("https://app.test/api/banque/callback?state=fixture&connection_id=local"));
}

beforeEach(() => {
  vi.clearAllMocks();
  fx.consume.mockResolvedValue("local-id");
  fx.authorize.mockResolvedValue({});
  fx.get.mockReturnValue(undefined);
  prismaMock.bankConnection.findUnique.mockResolvedValue({ societyId: "soc-A" } as never);
  prismaMock.bankConnection.update.mockResolvedValue({} as never);
});

it("initialise la société autorisée après écriture et conserve la référence locale", async () => {
  await expect(callback()).rejects.toThrow("/banque/connexion?ref=local-id");
  expect(fx.authorize).toHaveBeenCalledWith("user", "soc-A", expect.objectContaining({ module: "banque" }));
  expect(fx.set).toHaveBeenCalledWith(ACTIVE_SOCIETY_COOKIE, "soc-A", ACTIVE_SOCIETY_COOKIE_OPTIONS);
  expect(fx.set.mock.invocationCallOrder[0]).toBeGreaterThan(prismaMock.bankConnection.update.mock.invocationCallOrder[0]);
});

it("préserve une sélection faite dans un autre onglet", async () => {
  fx.get.mockReturnValue({ value: "soc-B" });
  await expect(callback()).rejects.toThrow("/banque/connexion?ref=local-id");
  expect(fx.set).not.toHaveBeenCalled();
});

it("ne change pas de société en cas de refus", async () => {
  fx.authorize.mockRejectedValueOnce(new Error("refus"));
  await expect(callback()).rejects.toThrow("/banque?error=unauthorized");
  expect(prismaMock.bankConnection.update).not.toHaveBeenCalled();
  expect(fx.set).not.toHaveBeenCalled();
});

it("ne change pas de société après une erreur de mise à jour", async () => {
  prismaMock.bankConnection.update.mockRejectedValueOnce(new Error("test"));
  await expect(callback()).rejects.toThrow("/banque?error=callback_failed");
  expect(fx.set).not.toHaveBeenCalled();
});

it("ne change pas de société si la reprise est expirée", async () => {
  fx.consume.mockResolvedValueOnce(null);
  await expect(callback()).rejects.toThrow("/banque?error=invalid_state");
  expect(fx.set).not.toHaveBeenCalled();
});
