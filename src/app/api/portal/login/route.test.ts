// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const mocks = vi.hoisted(() => ({
  createPortalSession: vi.fn(),
  compare: vi.fn(),
  hash: vi.fn(),
  ipLimit: vi.fn(),
  accountLimit: vi.fn(),
  resetUsedTokens: vi.fn(),
}));

vi.mock("@/lib/portal-auth", () => ({ createPortalSession: mocks.createPortalSession }));
vi.mock("bcryptjs", () => ({ compare: mocks.compare, hash: mocks.hash }));
vi.mock("@/lib/email", () => ({ sendPortalLoginCodeEmail: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  getPortalRatelimit: () => ({ limit: mocks.ipLimit }),
  getPortalLoginAttemptRatelimit: () => ({ limit: mocks.accountLimit, resetUsedTokens: mocks.resetUsedTokens }),
}));

import { POST } from "./route";

function request(body: unknown) {
  return new Request("http://localhost/api/portal/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.0.1" },
    body: JSON.stringify(body),
  }) as never;
}

const FUTURE = new Date(Date.now() + 15 * 60 * 1000);
const activeTenant = {
  id: "tenant-1",
  portalAccess: { id: "pa-1", isActive: true, activationCode: "hash", activationCodeExpiresAt: FUTURE },
};

describe("POST /api/portal/login — étape 2 (code)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ipLimit.mockResolvedValue({ success: true, reset: 0 });
    mocks.accountLimit.mockResolvedValue({ success: true, reset: 0 });
    mocks.compare.mockResolvedValue(false);
    prismaMock.tenant.findMany.mockResolvedValue([activeTenant] as never);
  });

  it("compte les essais par courriel (indépendamment de l'IP)", async () => {
    await POST(request({ email: "Jean@Example.com", code: "123456" }));
    expect(mocks.accountLimit).toHaveBeenCalledWith("email:jean@example.com");
  });

  it("après 5 essais : 429, code invalidé, aucune session même avec le bon code", async () => {
    mocks.accountLimit.mockResolvedValue({ success: false, reset: Date.now() + 60_000 });
    mocks.compare.mockResolvedValue(true);

    const res = await POST(request({ email: "jean@example.com", code: "123456" }));
    expect(res.status).toBe(429);
    expect(prismaMock.tenantPortalAccess.update).toHaveBeenCalledWith({
      where: { id: "pa-1" },
      data: { activationCode: null, activationCodeExpiresAt: null },
    });
    expect(mocks.createPortalSession).not.toHaveBeenCalled();
  });

  it("compte inconnu : même réponse qu'un code invalide", async () => {
    prismaMock.tenant.findMany.mockResolvedValue([] as never);
    prismaMock.tenantMandataire.findMany.mockResolvedValue([] as never);
    const unknown = await POST(request({ email: "x@example.com", code: "123456" }));

    prismaMock.tenant.findMany.mockResolvedValue([activeTenant] as never);
    const wrong = await POST(request({ email: "jean@example.com", code: "123456" }));

    expect(unknown.status).toBe(400);
    expect(unknown.status).toBe(wrong.status);
    expect(await unknown.json()).toEqual(await wrong.json());
  });

  it("code valide : session ouverte et compteur remis à zéro", async () => {
    mocks.compare.mockResolvedValue(true);
    prismaMock.tenantPortalAccess.update.mockResolvedValue({} as never);

    const res = await POST(request({ email: "jean@example.com", code: "123456" }));
    expect(res.status).toBe(200);
    expect(mocks.resetUsedTokens).toHaveBeenCalledWith("email:jean@example.com");
    expect(mocks.createPortalSession).toHaveBeenCalledWith("tenant-1", "jean@example.com");
  });
});
