// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const mocks = vi.hoisted(() => ({
  createPortalSession: vi.fn(),
  compare: vi.fn(),
  limit: vi.fn(),
}));

vi.mock("@/lib/portal-auth", () => ({ createPortalSession: mocks.createPortalSession }));
vi.mock("bcryptjs", () => ({ compare: mocks.compare }));
vi.mock("@/lib/rate-limit", () => ({
  getPortalActivateAttemptRatelimit: () => ({ limit: mocks.limit }),
}));

import { POST } from "./route";

function request(body: unknown) {
  return new Request("http://localhost/api/portal/activate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
}

const FUTURE = new Date(Date.now() + 60 * 60 * 1000);
const tenantWithCode = {
  id: "tenant-1",
  societyId: "soc-1",
  portalAccess: { id: "pa-1", activationCode: "hash", activationCodeExpiresAt: FUTURE },
};

describe("POST /api/portal/activate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.limit.mockResolvedValue({ success: true, reset: 0 });
    mocks.compare.mockResolvedValue(false);
  });

  it("compte les essais par courriel normalisé", async () => {
    prismaMock.tenant.findMany.mockResolvedValue([tenantWithCode] as never);
    await POST(request({ email: "Jean@Example.com", code: "123456" }));
    expect(mocks.limit).toHaveBeenCalledWith(expect.stringMatching(/^email:[a-f0-9]{64}$/));
  });

  it("après 5 essais : 429 et codes en attente invalidés, même avec le bon code", async () => {
    mocks.limit.mockResolvedValue({ success: false, reset: Date.now() + 60_000 });
    mocks.compare.mockResolvedValue(true);
    prismaMock.tenant.findMany.mockResolvedValue([tenantWithCode] as never);

    const res = await POST(request({ email: "jean@example.com", code: "123456" }));
    expect(res.status).toBe(429);
    expect(prismaMock.tenantPortalAccess.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pa-1"] } },
      data: { activationCode: null, activationCodeExpiresAt: null },
    });
    expect(prismaMock.tenantPortalAccess.update).not.toHaveBeenCalled();
    expect(mocks.createPortalSession).not.toHaveBeenCalled();
  });

  it("compte inconnu et code invalide : même réponse (pas d'énumération)", async () => {
    prismaMock.tenant.findMany.mockResolvedValue([] as never);
    const unknown = await POST(request({ email: "x@example.com", code: "123456" }));

    prismaMock.tenant.findMany.mockResolvedValue([tenantWithCode] as never);
    const wrong = await POST(request({ email: "jean@example.com", code: "123456" }));

    expect(unknown.status).toBe(wrong.status);
    expect(await unknown.json()).toEqual(await wrong.json());
  });

  it("aucune session si la consommation conditionnelle échoue", async () => {
    mocks.compare.mockResolvedValue(true);
    prismaMock.tenant.findMany.mockResolvedValue([tenantWithCode] as never);
    prismaMock.tenantPortalAccess.updateMany.mockResolvedValue({ count: 0 });
    const res = await POST(request({ email: "jean@example.com", code: "123456" }));
    expect(res.status).toBe(400);
    expect(mocks.createPortalSession).not.toHaveBeenCalled();
    expect(prismaMock.tenantPortalAccess.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        tenantId: "tenant-1",
        tenant: { societyId: "soc-1", isActive: true, deletedAt: null },
        activationCode: "hash",
        activationCodeExpiresAt: { gt: expect.any(Date) },
      }),
    }));
  });

  it("code valide : active le portail et ouvre la session", async () => {
    mocks.compare.mockResolvedValue(true);
    prismaMock.tenant.findMany.mockResolvedValue([tenantWithCode] as never);
    prismaMock.tenantPortalAccess.updateMany.mockResolvedValue({ count: 1 });

    const res = await POST(request({ email: "jean@example.com", code: "123456" }));
    expect(res.status).toBe(200);
    expect(mocks.createPortalSession).toHaveBeenCalledWith("tenant-1", "jean@example.com", "soc-1");
  });
});
