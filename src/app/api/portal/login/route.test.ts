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
  requestLimit: vi.fn(),
}));

vi.mock("@/lib/portal-auth", () => ({ createPortalSession: mocks.createPortalSession }));
vi.mock("bcryptjs", () => ({ compare: mocks.compare, hash: mocks.hash }));
vi.mock("@/lib/email", () => ({ sendPortalLoginCodeEmail: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  getPortalRatelimit: () => ({ limit: mocks.ipLimit }),
  getPortalLoginAttemptRatelimit: () => ({ limit: mocks.accountLimit, resetUsedTokens: mocks.resetUsedTokens }),
  getPortalCodeRequestRatelimit: () => ({ limit: mocks.requestLimit }),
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
  societyId: "soc-1",
  portalAccess: { id: "pa-1", isActive: true, activationCode: "hash", activationCodeExpiresAt: FUTURE },
};

describe("POST /api/portal/login — étape 2 (code)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.tenantMandataire.findMany.mockResolvedValue([]);
    mocks.ipLimit.mockResolvedValue({ success: true, reset: 0 });
    mocks.accountLimit.mockResolvedValue({ success: true, reset: 0 });
    mocks.compare.mockResolvedValue(false);
    prismaMock.tenant.findMany.mockResolvedValue([activeTenant] as never);
  });

  it("ne choisit pas arbitrairement une société en présence de deux dossiers actifs", async () => {
    prismaMock.tenant.findMany.mockResolvedValue([activeTenant,
      { ...activeTenant, id: "tenant-2", societyId: "soc-2" }] as never);
    mocks.compare.mockResolvedValue(true);
    const res = await POST(request({ email: "jean@example.com", code: "123456" }));
    expect(res.ok).toBe(false);
    expect(mocks.createPortalSession).not.toHaveBeenCalled();
  });

  it("réserve le choix au détenteur du code et ne le consomme qu’une fois", async () => {
    const email = "jean@example.com";
    prismaMock.tenant.findMany.mockResolvedValue([{ ...activeTenant, society: { name: "SCI A" } }] as never);
    prismaMock.tenantMandataire.findMany.mockResolvedValue([{ id: "m", tenant: {
      ...activeTenant, id: "tenant-2", societyId: "soc-2", society: { name: "SCI B" },
    } }] as never);
    mocks.requestLimit.mockResolvedValue({ success: true });
    mocks.hash.mockResolvedValue("digest");
    const start = await POST(request({ email }));
    expect(await start.json()).toEqual({ codeSent: true });
    await vi.waitFor(() => expect(prismaMock.verificationToken.upsert).toHaveBeenCalledOnce());
    prismaMock.verificationToken.findUnique.mockResolvedValue({ identifier: "otp:digest" } as never);
    prismaMock.verificationToken.updateMany.mockResolvedValue({ count: 1 });
    mocks.compare.mockResolvedValue(true);
    const response = await POST(request({ email, code: "123456" }));
    const { ticket, choices } = await response.json();
    expect(choices).toEqual(["SCI A", "SCI B"]);
    expect(mocks.createPortalSession).not.toHaveBeenCalled();
    const update = prismaMock.verificationToken.updateMany.mock.calls[0][0].data;
    prismaMock.verificationToken.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
    const choose = () => POST(request({ email, ticket, index: 1 }));
    expect((await choose()).status).toBe(200);
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ identifier: update.identifier, expires: { gt: expect.any(Date) } }),
    }));
    expect((await choose()).status).toBe(400);
    expect(mocks.createPortalSession).toHaveBeenCalledExactlyOnceWith("tenant-2", email, "soc-2");
  });

  it("compte les essais par courriel (indépendamment de l'IP)", async () => {
    await POST(request({ email: "Jean@Example.com", code: "123456" }));
    expect(mocks.accountLimit).toHaveBeenCalledWith(expect.stringMatching(/^email:[a-f0-9]{64}$/));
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

  it("aucune session si la consommation conditionnelle échoue", async () => {
    mocks.compare.mockResolvedValue(true);
    prismaMock.tenant.findMany.mockResolvedValue([activeTenant] as never);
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

  it("code valide : session ouverte et compteur remis à zéro", async () => {
    mocks.compare.mockResolvedValue(true);
    prismaMock.tenantPortalAccess.updateMany.mockResolvedValue({ count: 1 });

    const res = await POST(request({ email: "jean@example.com", code: "123456" }));
    expect(res.status).toBe(200);
    expect(mocks.resetUsedTokens).toHaveBeenCalledWith(expect.stringMatching(/^email:[a-f0-9]{64}$/));
    expect(mocks.createPortalSession).toHaveBeenCalledWith("tenant-1", "jean@example.com", "soc-1");
  });
});

describe("POST /api/portal/login — jokers d'ILIKE (revue adverse du 16/12/2026)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.tenantMandataire.findMany.mockResolvedValue([]);
    mocks.ipLimit.mockResolvedValue({ success: true, reset: 0 });
    mocks.accountLimit.mockResolvedValue({ success: true, reset: 0 });
    mocks.requestLimit.mockResolvedValue({ success: true });
    prismaMock.tenant.findMany.mockResolvedValue([] as never);
    prismaMock.tenantMandataire.findMany.mockResolvedValue([] as never);
  });

  it("« jean_dupont@… » ne désigne pas « jean.dupont@… » : le `_` est échappé dans la recherche du locataire et du mandataire", async () => {
    // Prisma 7.6 : `equals` sans casse = `ILIKE $1`, valeur non échappée — le code
    // partirait à l'adresse saisie, celle d'un tiers.
    await POST(request({ email: "jean_dupont@outlook.fr" }));

    const tenantWhere = JSON.stringify(prismaMock.tenant.findMany.mock.calls[0][0]);
    expect(tenantWhere).toContain('"equals":"jean\\\\_dupont@outlook.fr"');
    expect(tenantWhere).not.toContain('"equals":"jean_dupont@outlook.fr"');
    const mandataireWhere = JSON.stringify(prismaMock.tenantMandataire.findMany.mock.calls[0][0]);
    expect(mandataireWhere).toContain('"equals":"jean\\\\_dupont@outlook.fr"');
  });
});

describe("POST /api/portal/login — blocage par un tiers (revue de sécurité du 20/12/2026)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.tenantMandataire.findMany.mockResolvedValue([]);
    mocks.ipLimit.mockResolvedValue({ success: true, reset: 0 });
    mocks.hash.mockResolvedValue("nouveau-hash");
    mocks.requestLimit.mockResolvedValue({ success: true });
    prismaMock.tenant.findMany.mockResolvedValue([{ ...activeTenant, entityType: "PERSONNE_PHYSIQUE", firstName: "Jean", lastName: "D" }] as never);
    prismaMock.tenantPortalAccess.updateMany.mockResolvedValue({ count: 1 });
  });

  it("un nouveau code remet le compteur d'essais à zéro : le locataire peut toujours se reconnecter", async () => {
    const res = await POST(request({ email: "Jean@Example.com" }));
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(mocks.resetUsedTokens).toHaveBeenCalledWith(expect.stringMatching(/^email:[a-f0-9]{64}$/)));
  });

  it("aucune remise à zéro pour une adresse sans portail (pas d'oracle)", async () => {
    prismaMock.tenant.findMany.mockResolvedValue([] as never);
    prismaMock.tenantMandataire.findMany.mockResolvedValue([] as never);
    const res = await POST(request({ email: "inconnu@example.com" }));
    expect(await res.json()).toEqual({ codeSent: true });
    expect(mocks.resetUsedTokens).not.toHaveBeenCalled();
  });

  it("au-delà de 3 demandes de code par heure pour l'adresse : 429, ni code ni remise à zéro", async () => {
    mocks.requestLimit.mockResolvedValue({ success: false });
    const res = await POST(request({ email: "Jean@Example.com" }));
    expect(res.status).toBe(429);
    expect(mocks.requestLimit).toHaveBeenCalledWith(expect.stringMatching(/^email:[a-f0-9]{64}$/));
    expect(mocks.resetUsedTokens).not.toHaveBeenCalled();
    expect(prismaMock.tenantPortalAccess.update).not.toHaveBeenCalled();
  });
});
