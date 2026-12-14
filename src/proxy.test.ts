// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ limit: vi.fn(), used: [] as string[] }));

vi.mock("@/lib/auth", () => ({ auth: (handler: unknown) => handler }));
vi.mock("@/lib/rate-limit", () => {
  const make = (name: string) => () => ({
    limit: (key: string) => {
      mocks.used.push(`${name}|${key}`);
      return mocks.limit(key);
    },
  });
  return {
    getLoginRatelimit: make("login"),
    get2FARatelimit: make("2fa"),
    getSignupRatelimit: make("signup"),
    getPortalRatelimit: make("portal"),
    getAIRatelimit: make("ai"),
    getApiRatelimit: make("api"),
  };
});

import proxy from "./proxy";

type Handler = (req: unknown) => Promise<Response>;

function req(pathname: string, method = "POST", authData: unknown = null) {
  const url = `http://localhost${pathname}`;
  return {
    nextUrl: new URL(url),
    url,
    method,
    headers: new Headers({ "x-forwarded-for": "203.0.113.9" }),
    cookies: { get: () => undefined },
    auth: authData,
  };
}

describe("proxy — limitation avant les routes publiques", () => {
  beforeEach(() => {
    mocks.used.length = 0;
    mocks.limit.mockReset();
    mocks.limit.mockResolvedValue({ success: true, reset: Date.now() + 10_000 });
  });

  it.each([
    ["/login", "login"],
    ["/api/auth/callback/credentials", "login"],
    ["/login/two-factor", "2fa"],
    ["/signup", "signup"],
    ["/signup/confirm", "signup"],
    ["/api/portal/login", "portal"],
    ["/api/portal/activate", "portal"],
    ["/api/documents/doc-1/analyze", "ai"],
  ])("%s : le limiteur %s est appliqué", async (path, kind) => {
    await (proxy as unknown as Handler)(req(path));
    expect(mocks.used[0]).toBe(`${kind}|proxy:${kind}:203.0.113.9`);
  });

  it("renvoie 429 quand la limite est atteinte, même sur une route publique", async () => {
    mocks.limit.mockResolvedValue({ success: false, reset: Date.now() + 5_000 });
    const res = await (proxy as unknown as Handler)(req("/api/auth/callback/credentials"));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
  });

  it("ne compte pas l'affichage (GET) des pages de connexion", async () => {
    await (proxy as unknown as Handler)(req("/login", "GET"));
    expect(mocks.used).toEqual([]);
  });

  it("session à moitié ouverte : redirigée vers la saisie du second facteur", async () => {
    const res = await (proxy as unknown as Handler)(
      req("/proprietaire", "GET", { user: { id: "u" }, requires2FA: true, twoFactorVerified: false })
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login/two-factor");
  });
});

describe("proxy — routes publiques et session à moitié ouverte", () => {
  const HALF = { user: { id: "u" }, requires2FA: true, twoFactorVerified: false };

  beforeEach(() => {
    mocks.limit.mockReset();
    mocks.limit.mockResolvedValue({ success: true, reset: Date.now() + 10_000 });
  });

  it.each(["/dataroom", "/dataroom/dr-1", "/dataroom/shareholders"])(
    "%s (page de l'espace) n'est pas publique : sans session → connexion",
    async (path) => {
      const res = await (proxy as unknown as Handler)(req(path, "GET"));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/login");
    }
  );

  it.each(["/dataroom", "/dataroom/dr-1"])(
    "%s : session à moitié ouverte → saisie du second facteur",
    async (path) => {
      const res = await (proxy as unknown as Handler)(req(path, "GET", HALF));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/login/two-factor");
    }
  );

  it("la page de partage public reste accessible sans session", async () => {
    const res = await (proxy as unknown as Handler)(req("/dataroom/share/tok-1", "GET"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("API : session à moitié ouverte → 401", async () => {
    const res = await (proxy as unknown as Handler)(req("/api/leases", "GET", HALF));
    expect(res.status).toBe(401);
  });
});


describe("proxy — Content-Security-Policy", () => {
  beforeEach(() => {
    mocks.limit.mockReset();
    mocks.limit.mockResolvedValue({ success: true, reset: Date.now() + 10_000 });
  });

  it.each(["/", "/login", "/pricing", "/cgu", "/portal", "/portal/factures", "/dataroom/share/jeton-public", "/signup"])(
    "%s : politique publique sans nonce (compatible pages pré-rendues)",
    async (path) => {
      const res = await (proxy as unknown as Handler)(req(path, "GET"));
      const csp = res.headers.get("content-security-policy");
      expect(csp).toBeTruthy();
      expect(csp).not.toContain("nonce-");
      expect(csp).toContain("frame-ancestors 'self'");
      expect(csp).toContain("object-src 'self' blob:");
      expect(csp).toContain("form-action 'self'");
    }
  );

  it("routes API publiques et du portail : pas de CSP de page", async () => {
    const res = await (proxy as unknown as Handler)(req("/api/portal/documents", "GET"));
    expect(res.headers.get("content-security-policy")).toBeNull();
  });

  it("espace authentifié : politique à nonce", async () => {
    const res = await (proxy as unknown as Handler)(
      req("/proprietaire", "GET", { user: { id: "u" }, requires2FA: false, twoFactorVerified: true })
    );
    expect(res.headers.get("content-security-policy")).toMatch(/'nonce-[^']+' 'wasm-unsafe-eval' 'strict-dynamic'/);
  });
});
