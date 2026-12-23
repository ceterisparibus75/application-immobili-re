// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/env", () => ({ env: { AUTH_URL: "https://app.test" } }));

import { consumePortalMagicLink, generatePortalMagicLink, hashPortalMagicToken } from "./portal-magic-link";

const TOKEN = "a".repeat(64);

function mockLink(overrides: Record<string, unknown> = {}) {
  prismaMock.portalMagicLink.findFirst.mockResolvedValue({
    id: "ml-1",
    tenantId: "t-1",
    mandataireId: null,
    usedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    tenant: { id: "t-1", societyId: "s-1", email: "loc@test.fr", isActive: true, deletedAt: null },
    mandataire: null,
    ...overrides,
  } as never);
}

describe("generatePortalMagicLink", () => {
  it("ne stocke que l'empreinte du jeton, le lien contient le jeton", async () => {
    prismaMock.portalMagicLink.create.mockResolvedValue({} as never);
    const { url, token } = await generatePortalMagicLink({ tenantId: "t-1" });

    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(url).toBe(`https://app.test/api/portal/magic/${token}`);
    const stored = prismaMock.portalMagicLink.create.mock.calls[0][0].data.token;
    expect(stored).toBe(hashPortalMagicToken(token));
    expect(stored).not.toContain(token);
  });
});

describe("consumePortalMagicLink", () => {
  beforeEach(() => {
    prismaMock.portalMagicLink.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.tenantPortalAccess.updateMany.mockResolvedValue({ count: 1 });
  });

  it("cherche l'empreinte uniquement puis consomme atomiquement", async () => {
    mockLink();
    const identity = await consumePortalMagicLink(TOKEN, { ipAddress: "1.2.3.4" });

    expect(identity).toEqual({ societyId: "s-1", tenantId: "t-1", tenantEmail: "loc@test.fr", mandataireId: null, mandataireEmail: null });
    expect(prismaMock.portalMagicLink.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { token: hashPortalMagicToken(TOKEN) } })
    );
    expect(prismaMock.portalMagicLink.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: "ml-1", usedAt: null, tenant: expect.objectContaining({ societyId: "s-1" }) }) })
    );
  });

  it("refuse un mandataire rattaché à un autre locataire", async () => {
    mockLink({ mandataireId: "m", mandataire: { id: "m", tenantId: "t-2", canAccessPortal: true } });
    expect(await consumePortalMagicLink(TOKEN, {})).toBeNull();
    expect(prismaMock.portalMagicLink.updateMany).not.toHaveBeenCalled();
  });

  it("refuse le second clic simultané (lien consommé entre-temps)", async () => {
    mockLink();
    prismaMock.portalMagicLink.updateMany.mockResolvedValue({ count: 0 });

    expect(await consumePortalMagicLink(TOKEN, {})).toBeNull();
    expect(prismaMock.tenantPortalAccess.updateMany).not.toHaveBeenCalled();
  });

  it("refuse une empreinte lue en base soumise comme jeton", async () => {
    expect(await consumePortalMagicLink(hashPortalMagicToken(TOKEN), {})).toBeNull();
    expect(await consumePortalMagicLink("b".repeat(63), {})).toBeNull();
    expect(prismaMock.portalMagicLink.findFirst).not.toHaveBeenCalled();
  });

  it("refuse un lien déjà utilisé ou expiré", async () => {
    mockLink({ usedAt: new Date() });
    expect(await consumePortalMagicLink(TOKEN, {})).toBeNull();
    mockLink({ expiresAt: new Date(Date.now() - 1000) });
    expect(await consumePortalMagicLink(TOKEN, {})).toBeNull();
    expect(prismaMock.portalMagicLink.updateMany).not.toHaveBeenCalled();
  });
});
