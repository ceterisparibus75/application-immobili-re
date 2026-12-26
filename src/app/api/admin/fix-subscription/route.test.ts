// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ session: vi.fn(), admin: vi.fn(), list: vi.fn(), cron: vi.fn() }));
vi.mock("@/lib/auth-session", () => ({ getFullSession: mocks.session }));
vi.mock("@/lib/permissions", () => ({ requireSuperAdmin: mocks.admin }));
vi.mock("@/lib/cron-auth", () => ({ verifyCronSecret: mocks.cron }));
vi.mock("@/lib/stripe", () => ({ getStripe: () => ({ subscriptions: { list: mocks.list } }) }));
vi.mock("@/lib/public-api/access-cache", () => ({ invalidateApiAccessCache: vi.fn() }));

const call = () => POST(new NextRequest("https://example.test/api/admin/fix-subscription", { method: "POST" }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.cron.mockReturnValue(true);
  mocks.session.mockResolvedValue({ user: { id: "u" } });
});

it("exige le secret, une session complète et le rôle super administrateur", async () => {
  mocks.cron.mockReturnValueOnce(false);
  expect((await call()).status).toBe(401);
  mocks.session.mockResolvedValueOnce(null);
  expect((await call()).status).toBe(401);
  mocks.admin.mockRejectedValueOnce(new Error("refus"));
  expect((await call()).status).toBe(403);
  expect(mocks.admin).toHaveBeenCalledWith("u");
  expect(mocks.list).not.toHaveBeenCalled();
});

it("retourne uniquement les compteurs sans détails Stripe ni erreurs internes", async () => {
  mocks.list.mockResolvedValueOnce({ data: [] }).mockRejectedValueOnce(new Error("client-confidentiel"));
  expect(await (await call()).json()).toEqual({ found: 0, synced: 0 });
  const result = await call();
  expect(result.status).toBe(502);
  expect(await result.text()).not.toContain("client-confidentiel");
});
