// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { SignJWT, jwtVerify } from "jose";

const cookieStoreMock = vi.hoisted(() => ({
  set: vi.fn(),
  get: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue(cookieStoreMock),
}));

vi.mock("@/lib/env", () => ({ env: process.env }));

import {
  createPortalSession,
  getPortalSession,
  getPortalSigningKey,
  requirePortalAuth,
  clearPortalSession,
} from "./portal-auth";

const AUTH_SECRET = "test-auth-secret-at-least-32-chars!!";

/** Jeton signé avec la clé dérivée du portail (ou une clé brute donnée). */
async function makeToken(payload: Record<string, unknown>, secret?: string): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setIssuer("portal")
    .setExpirationTime("24h")
    .sign(secret ? new TextEncoder().encode(secret) : getPortalSigningKey());
}

describe("portal-auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AUTH_SECRET = AUTH_SECRET;
  });

  // ── getPortalSecret (ligne 7) ────────────────────────────────────────────
  it("lève une erreur si AUTH_SECRET est absent (ligne 7)", async () => {
    delete process.env.AUTH_SECRET;
    await expect(createPortalSession("tenant-1", "alice@example.com", "s-1")).rejects.toThrow(
      "AUTH_SECRET est requis pour l'authentification du portail"
    );
    process.env.AUTH_SECRET = AUTH_SECRET;
  });

  // ── createPortalSession ──────────────────────────────────────────────────
  describe("createPortalSession", () => {
    it("appelle cookieStore.set avec portal-token", async () => {
      await createPortalSession("tenant-1", "alice@example.com", "s-1");
      expect(cookieStoreMock.set).toHaveBeenCalledOnce();
      expect(cookieStoreMock.set.mock.calls[0][0]).toBe("portal-token");
    });

    it("stocke un JWT signé (3 segments séparés par .)", async () => {
      await createPortalSession("tenant-1", "alice@example.com", "s-1");
      const token = cookieStoreMock.set.mock.calls[0][1] as string;
      expect(token.split(".")).toHaveLength(3);
    });

    it("normalise l'email en minuscules dans le payload", async () => {
      await createPortalSession("tenant-1", "ALICE@EXAMPLE.COM", "s-1");
      const token = cookieStoreMock.set.mock.calls[0][1] as string;
      const { payload } = await jwtVerify(token, getPortalSigningKey());
      expect(payload.societyId).toBe("s-1");
      expect(payload.email).toBe("alice@example.com");
    });

    it("signe avec une clé dérivée, jamais avec AUTH_SECRET brut", async () => {
      await createPortalSession("tenant-1", "alice@example.com", "s-1");
      const token = cookieStoreMock.set.mock.calls[0][1] as string;
      await expect(jwtVerify(token, new TextEncoder().encode(AUTH_SECRET))).rejects.toThrow();
      expect(Buffer.from(getPortalSigningKey()).toString("utf8")).not.toContain(AUTH_SECRET);
    });

    it("définit maxAge à 86400 (24h)", async () => {
      await createPortalSession("tenant-1", "alice@example.com", "s-1");
      const options = cookieStoreMock.set.mock.calls[0][2];
      expect(options.maxAge).toBe(86400);
      expect(options.httpOnly).toBe(true);
    });
  });

  // ── getPortalSession ─────────────────────────────────────────────────────
  describe("getPortalSession", () => {
    it("retourne null si aucun cookie portal-token", async () => {
      cookieStoreMock.get.mockReturnValue(undefined);
      const session = await getPortalSession();
      expect(session).toBeNull();
    });

    it("retourne la session si le token est valide", async () => {
      const token = await makeToken({ societyId: "s-1", tenantId: "tenant-42", email: "bob@example.com" });
      cookieStoreMock.get.mockReturnValue({ value: token });
      const session = await getPortalSession();
      expect(session).toEqual({ societyId: "s-1", tenantId: "tenant-42", email: "bob@example.com" });
    });

    it("refuse une session signée avec AUTH_SECRET brut, même émise avant la dérivation (transition retirée le 20/12/2026)", async () => {
      const iat = Math.floor(Date.UTC(2026, 11, 14, 10) / 1000);
      vi.useFakeTimers({ now: Date.UTC(2026, 11, 14, 12), toFake: ["Date"] });
      try {
        const token = await new SignJWT({ societyId: "s-1", tenantId: "tenant-old", email: "old@example.com" })
          .setProtectedHeader({ alg: "HS256" })
          .setIssuedAt(iat)
          .setIssuer("portal")
          .setExpirationTime(iat + 24 * 3600)
          .sign(new TextEncoder().encode(AUTH_SECRET));
        cookieStoreMock.get.mockReturnValue({ value: token });
        expect(await getPortalSession()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("refuse un jeton signé avec AUTH_SECRET brut émis après la période de transition", async () => {
      const iat = Math.floor(Date.UTC(2027, 1, 1) / 1000);
      vi.useFakeTimers({ now: Date.UTC(2027, 1, 1, 1), toFake: ["Date"] });
      try {
        const token = await new SignJWT({ societyId: "s-1", tenantId: "t1", email: "x@x.com" })
          .setProtectedHeader({ alg: "HS256" })
          .setIssuedAt(iat)
          .setIssuer("portal")
          .setExpirationTime(iat + 24 * 3600)
          .sign(new TextEncoder().encode(AUTH_SECRET));
        cookieStoreMock.get.mockReturnValue({ value: token });
        expect(await getPortalSession()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("retourne null si le token a un issuer incorrect", async () => {
      const token = await new SignJWT({ societyId: "s-1", tenantId: "t1", email: "x@x.com" })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt()
        .setIssuer("NOT_PORTAL")
        .setExpirationTime("24h")
        .sign(new TextEncoder().encode(AUTH_SECRET));
      cookieStoreMock.get.mockReturnValue({ value: token });
      const session = await getPortalSession();
      expect(session).toBeNull();
    });

    it("retourne null si le token est signé avec un mauvais secret", async () => {
      const token = await makeToken({ societyId: "s-1", tenantId: "t1", email: "x@x.com" }, "wrong-secret-xxxxxxxxxxxxxxxxxx");
      cookieStoreMock.get.mockReturnValue({ value: token });
      const session = await getPortalSession();
      expect(session).toBeNull();
    });

    it("refuse une ancienne session sans société", async () => {
      const token = await makeToken({ tenantId: "t1", email: "x@x.com" });
      cookieStoreMock.get.mockReturnValue({ value: token });
      expect(await getPortalSession()).toBeNull();
    });

    it("retourne null si tenantId manque dans le payload", async () => {
      const token = await makeToken({ email: "x@x.com" });
      cookieStoreMock.get.mockReturnValue({ value: token });
      const session = await getPortalSession();
      expect(session).toBeNull();
    });

    it("retourne null si email manque dans le payload", async () => {
      const token = await makeToken({ societyId: "s-1", tenantId: "t1" });
      cookieStoreMock.get.mockReturnValue({ value: token });
      const session = await getPortalSession();
      expect(session).toBeNull();
    });

    it("retourne null si le token est malformé", async () => {
      cookieStoreMock.get.mockReturnValue({ value: "not.a.jwt" });
      const session = await getPortalSession();
      expect(session).toBeNull();
    });
  });

  // ── requirePortalAuth ────────────────────────────────────────────────────
  describe("requirePortalAuth", () => {
    it("retourne la session si valide", async () => {
      const token = await makeToken({ societyId: "s-1", tenantId: "tenant-99", email: "test@test.com" });
      cookieStoreMock.get.mockReturnValue({ value: token });
      const session = await requirePortalAuth();
      expect(session.tenantId).toBe("tenant-99");
    });

    it("lève une erreur si aucune session valide", async () => {
      cookieStoreMock.get.mockReturnValue(undefined);
      await expect(requirePortalAuth()).rejects.toThrow("Accès portail non autorisé");
    });
  });

  // ── clearPortalSession ───────────────────────────────────────────────────
  describe("clearPortalSession", () => {
    it("appelle cookieStore.delete avec portal-token", async () => {
      await clearPortalSession();
      expect(cookieStoreMock.delete).toHaveBeenCalledWith("portal-token");
    });
  });
});
