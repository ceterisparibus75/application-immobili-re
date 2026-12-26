import { describe, it, expect } from "vitest";
import {
  preAuthRateLimitKey,
  rateLimitUserId,
  selectApiRateLimit,
  selectPreAuthRateLimit,
} from "./rate-limit-routes";

describe("selectPreAuthRateLimit", () => {
  it.each([
    ["/login", "POST", "login"],
    ["/api/auth/callback/credentials", "POST", "login"],
    ["/api/auth/forgot-password", "POST", "login"],
    ["/api/auth/reset-password", "POST", "login"],
    ["/login/two-factor", "POST", "2fa"],
    ["/signup", "POST", "signup"],
    ["/signup/confirm", "POST", "signup"],
    ["/api/portal/login", "POST", "portal"],
    ["/api/portal/activate", "POST", "portal"],
    ["/api/documents/abc/analyze", "POST", "ai"],
    ["/api/supplier-invoices/abc/analyze", "POST", "ai"],
    ["/api/auth/session", "POST", "auth-api"],
  ] as const)("%s %s → %s", (path, method, expected) => {
    expect(selectPreAuthRateLimit(path, method)).toBe(expected);
  });

  it.each([
    ["/login", "GET"],
    ["/login/two-factor", "GET"],
    ["/signup/confirm", "GET"],
    ["/api/auth/session", "GET"],
    ["/api/auth/csrf", "GET"],
    ["/proprietaire", "POST"],
    ["/api/portal/documents", "POST"],
  ])("%s %s → aucune limite préalable", (path, method) => {
    expect(selectPreAuthRateLimit(path, method)).toBeNull();
  });
});

describe("selectPreAuthRateLimit — appels internes", () => {
  it("analyse appelée avec le secret des tâches planifiées : aucune limite", () => {
    expect(selectPreAuthRateLimit("/api/documents/abc/analyze", "POST", { internalCall: true })).toBeNull();
  });

  it("le secret ne dispense que les analyses, pas la connexion", () => {
    expect(selectPreAuthRateLimit("/login", "POST", { internalCall: true })).toBe("login");
  });
});

describe("rateLimitUserId", () => {
  it("session complète → identifiant", () => {
    expect(rateLimitUserId({ user: { id: "u-1" }, requires2FA: false, twoFactorVerified: false })).toBe("u-1");
    expect(rateLimitUserId({ user: { id: "u-1" }, requires2FA: true, twoFactorVerified: true })).toBe("u-1");
  });

  it.each([
    ["sans session", null],
    ["session à moitié ouverte", { user: { id: "u-1" }, requires2FA: true, twoFactorVerified: false }],
    ["sans identifiant", { user: {} }],
    ["identifiant vide", { user: { id: "" } }],
    ["identifiant non textuel", { user: { id: 42 } }],
  ])("%s → null", (_label, session) => {
    expect(rateLimitUserId(session)).toBeNull();
  });
});

describe("preAuthRateLimitKey", () => {
  it("analyse IA d'un utilisateur connecté : clé par utilisateur", () => {
    expect(preAuthRateLimitKey("ai", { userId: "u-1", ip: "203.0.113.9" })).toBe("proxy:ai:user:u-1");
  });

  it.each(["login", "2fa", "signup", "portal", "auth-api"] as const)(
    "%s : toujours par IP, même connecté",
    (kind) => {
      expect(preAuthRateLimitKey(kind, { userId: "u-1", ip: "203.0.113.9" })).toBe(`proxy:${kind}:203.0.113.9`);
    }
  );

  it("analyse IA sans session : par IP", () => {
    expect(preAuthRateLimitKey("ai", { userId: null, ip: "203.0.113.9" })).toBe("proxy:ai:203.0.113.9");
  });
});

describe("selectApiRateLimit", () => {
  const user = { userId: "u-1", ip: "203.0.113.9" };
  const anon = { userId: null, ip: "203.0.113.9" };

  it("utilisateur connecté : limite large, clé par utilisateur", () => {
    expect(selectApiRateLimit("/api/invoices/email-status", user)).toEqual({ kind: "api-user", key: "user:u-1" });
  });

  it("deux collègues derrière la même IP ont des compteurs distincts", () => {
    const a = selectApiRateLimit("/api/leases", { userId: "a", ip: "198.51.100.1" });
    const b = selectApiRateLimit("/api/leases", { userId: "b", ip: "198.51.100.1" });
    expect(a?.key).not.toBe(b?.key);
  });

  it("sans session : limite stricte par IP", () => {
    expect(selectApiRateLimit("/api/leases", anon)).toEqual({ kind: "api", key: "203.0.113.9" });
  });

  it("assistant IA : limite IA, par utilisateur s'il est connecté", () => {
    expect(selectApiRateLimit("/api/ai/chat", user)).toEqual({ kind: "ai", key: "user:u-1" });
    expect(selectApiRateLimit("/api/ai/chat", anon)).toEqual({ kind: "ai", key: "203.0.113.9" });
  });

  it.each(["/api/storage/signed-upload", "/api/storage/view"])("%s partage le plafond utilisateur", path => {
    expect(selectApiRateLimit(path, user)).toEqual({ kind: "api-user", key: "user:" + user.userId });
  });

  it("réserve un quota personnel à l’enregistrement GED", () => {
    expect(selectApiRateLimit("/api/documents/register", user)).toEqual({ kind: "register", key: "user:u-1" });
  });

  it.each(["/proprietaire", "/facturation"])(
    "%s : non limité ici",
    (path) => {
      expect(selectApiRateLimit(path, user)).toBeNull();
    }
  );
});
