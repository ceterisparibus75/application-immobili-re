// @vitest-environment node
import { expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { GET } from "./route";

const checks = vi.hoisted(() => ({ role: vi.fn(), key: vi.fn() }));
vi.mock("@/lib/api-auth", () => ({ getOptionalAuthenticatedRouteContext: async () => ({ userId: "u" }) }));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext: checks.role }));
vi.mock("@/lib/public-api/auth", () => ({ authenticatePublicApiRequest: checks.key }));

it("exige un administrateur pour la session et accepte une clé validée séparément", async () => {
  checks.role.mockResolvedValue(new NextResponse(null, { status: 403 }));
  const url = "https://app.test/api/v1/openapi";
  expect((await GET(new Request(url))).status).toBe(403);
  expect(checks.role).toHaveBeenCalledWith(expect.objectContaining({ minRole: "ADMIN_SOCIETE" }));
  checks.key.mockResolvedValue({ societyId: "s" });
  expect((await GET(new Request(url, { headers: { authorization: "Bearer test" } }))).status).toBe(200);
  expect(checks.key).toHaveBeenCalledOnce();
});
