// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ limit: vi.fn(), used: [] as string[], cronOk: false }));

vi.mock("@/lib/auth", () => ({ auth: (handler: unknown) => handler }));
vi.mock("@/lib/rate-limit", () => {
  const make = (name: string) => () => ({
    limit: (key: string) => {
      mocks.used.push(`${name}|${key}`);
      return mocks.limit(key);
    },
  });
  return {
    getDocumentRegisterRatelimit: make("register"),
    getCronRatelimit: make("cron"),
    getLoginRatelimit: make("login"),
    get2FARatelimit: make("2fa"),
    getSignupRatelimit: make("signup"),
    getPortalRatelimit: make("portal"),
    getAIRatelimit: make("ai"),
    getApiRatelimit: make("api"),
    getUserApiRatelimit: make("api-user"),
  };
});
vi.mock("@/lib/cron-auth", () => ({ verifyCronSecret: () => mocks.cronOk }));

import proxy, { config } from "./proxy";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";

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
    ["/api/cron/generate-drafts", "cron"],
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
    expect(mocks.used).toContain(`${kind}|proxy:${kind}:203.0.113.9`);
  });

  it("applique le proxy aux paramètres dynamiques, y compris les suffixes image", () => {
    for (const url of ["/api/storage/view/test.png", "/dataroom/share/test.svg", "/baux/test.jpg"]) {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    }
    expect(unstable_doesMiddlewareMatch({ config, url: "/_next/static/test.js" })).toBe(false);
  });

  it("isole les quotas d’enregistrement et d’action par utilisateur", async () => {
    const session = { user: { id: "u" }, requires2FA: false };
    await (proxy as unknown as Handler)(req("/api/documents/register", "POST", session));
    const action = req("/dashboard", "POST", session);
    action.headers.set("next-action", "test");
    await (proxy as unknown as Handler)(action);
    expect(mocks.used).toContain("register|user:u");
    expect(mocks.used).toContain("api-user|actions:u");
  });

  it.each([
    ["/banque/abc/rapprochement?transaction=ref_B-1&autre=2", "/banque/abc/rapprochement?transaction=ref_B-1"],
    ["/banque/abc/rapprochement", "/banque/abc/rapprochement"],
    ["/banque/abc/rapprochement?transaction=", "/banque/abc/rapprochement"],
    ["/banque?transaction=ref_B-1", "/banque"],
  ])("conserve le débit du lien direct entre connexion et sélection de société (%s)", async (link, target) => {
    const handle = proxy as unknown as Handler;
    const login = await handle(req(link, "GET"));
    expect(new URL(login.headers.get("location")!).searchParams.get("callbackUrl")).toBe(target);
    const page = await handle(req(link, "GET", { user: { id: "u" } }));
    expect(page.headers.get("x-middleware-request-x-pathname")).toBe(target);
  });

  it("remplace les en-têtes internes de la page de connexion", async () => {
    const page = req("/login", "GET");
    for (const key of ["x-society-id", "x-nonce", "x-pathname"]) page.headers.set(key, "client");
    const result = await (proxy as unknown as Handler)(page);
    for (const key of ["x-society-id", "x-nonce", "x-pathname"]) {
      expect(result.headers.get("x-middleware-request-" + key)).not.toBe("client");
    }
    expect(result.headers.get("content-security-policy")).toContain("'nonce-");
  });

  it.each([
    ["0", "", 503], ["0", "x-forwarded-for", 200], ["1", "x-forwarded-for", 503],
  ] as const)("production Vercel=%s, en-tête hors Vercel=%s, statut %s", async (vercel, header, status) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", vercel);
    vi.stubEnv("TRUSTED_IP_HEADER", header);
    try {
      const request = req("/api/cron/generate-drafts", "GET");
      expect((await (proxy as unknown as Handler)(request)).status).toBe(status);
      if (vercel === "1") {
        request.headers.set("x-vercel-forwarded-for", "203.0.113.10");
        expect((await (proxy as unknown as Handler)(request)).status).toBe(200);
        expect(mocks.used).toContain("cron|proxy:cron:203.0.113.10");
      }
    } finally { vi.unstubAllEnvs(); }
  });

  it.each([
    ["/documents/drive", null, "/login?callbackUrl=%2Fdocuments%2Fdrive"],
    ["/documents/drive", { user: { id: "u" }, requires2FA: true }, "/login/two-factor?resume=drive"],
    ["/login?callbackUrl=%2Fdocuments%2Fdrive", { user: { id: "u" } }, "/documents/drive"],
  ] as const)("conserve le domaine applicatif sur %s même si Auth.js présente www", async (path, session, expected) => {
    const request = req(path, "GET", session);
    request.url = "https://www.mygestia.immo" + path;
    request.nextUrl = new URL(request.url);
    request.headers.set("x-forwarded-host", "app.mygestia.immo");
    const result = await (proxy as unknown as Handler)(request);
    expect(result.headers.get("location")).toBe("https://app.mygestia.immo" + expected);
  });

  it("reprend uniquement la destination Drive prévue après connexion et second facteur", async () => {
    const handle = proxy as unknown as Handler;
    const user = { id: "u" };
    const login = await handle(req("/documents/drive", "GET"));
    expect(new URL(login.headers.get("location")!).searchParams.get("callbackUrl")).toBe("/documents/drive");
    const half = await handle(req("/documents/drive", "GET", { user, requires2FA: true, twoFactorVerified: false }));
    expect(half.headers.get("location")).toBe("http://localhost/login/two-factor?resume=drive");
    const active = await handle(req("/login?callbackUrl=%2Fdocuments%2Fdrive", "GET", { user }));
    expect(active.headers.get("location")).toBe("http://localhost/documents/drive");
    const other = await handle(req("/login?callbackUrl=%2F%2Fexample.invalid", "GET", { user }));
    expect(other.headers.get("location")).toBe("http://localhost/proprietaire");
  });

  it("reprend le retour Powens après reconnexion et double facteur", async () => {
    const state = "conn." + "a".repeat(64);
    const handle = proxy as unknown as Handler;
    const start = await handle(req("/api/banque/callback?state=" + state + "&connection_id=42", "GET"));
    expect(start.headers.get("location")).toBe("http://localhost/banque/reprise");
    expect(start.headers.get("set-cookie")).toContain("HttpOnly");
    const login = await handle(req("/banque/reprise", "GET"));
    expect(new URL(login.headers.get("location")!).searchParams.get("callbackUrl")).toBe("/banque/reprise");
    const half = await handle(req("/banque/reprise", "GET", { user: { id: "u" }, requires2FA: true }));
    expect(half.headers.get("location")).toContain("/login/two-factor?resume=powens");
    const res = await handle({ ...req("/banque/reprise", "GET", { user: { id: "u" } }),
      cookies: { get: () => ({ value: state + ":42" }) } });
    expect(res.headers.get("location")).toBe("http://localhost/api/banque/callback?state=" + state + "&connection_id=42");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("partage le quota des actions publiques entre pages", async () => {
    await (proxy as unknown as Handler)(req("/pricing"));
    await (proxy as unknown as Handler)(req("/signup"));
    expect(mocks.used.filter(key => key === "signup|page-action:203.0.113.9")).toHaveLength(2);
  });

  it("analyse appelée par une tâche interne (secret valide) : non limitée", async () => {
    mocks.cronOk = true;
    try {
      await (proxy as unknown as Handler)(req("/api/documents/doc-1/analyze"));
    } finally {
      mocks.cronOk = false;
    }
    expect(mocks.used).toEqual([]);
  });

  it("analyse lancée par un utilisateur connecté : compteur par utilisateur", async () => {
    await (proxy as unknown as Handler)(
      req("/api/documents/doc-1/analyze", "POST", { user: { id: "u-1" }, requires2FA: false })
    );
    expect(mocks.used[0]).toBe("ai|proxy:ai:user:u-1");
  });

  it("laisse un client connecté comparer les solutions depuis la vitrine", async () => {
    const response = await (proxy as unknown as Handler)(req("/pricing/solutions", "GET", { user: { id: "client" } }));
    expect(response.status).toBe(200);
    expect(response.headers.has("location")).toBe(false);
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

describe("proxy — limite des routes API", () => {
  const FULL = { user: { id: "u-1" }, requires2FA: false, twoFactorVerified: false };

  beforeEach(() => {
    mocks.used.length = 0;
    mocks.limit.mockReset();
    mocks.limit.mockResolvedValue({ success: true, reset: Date.now() + 10_000 });
  });

  it("utilisateur connecté : limite par utilisateur", async () => {
    await (proxy as unknown as Handler)(req("/api/leases", "GET", FULL));
    expect(mocks.used).toEqual(["api-user|user:u-1"]);
  });

  it("sans session : limite stricte par IP", async () => {
    await (proxy as unknown as Handler)(req("/api/leases", "GET"));
    expect(mocks.used).toEqual(["api|203.0.113.9"]);
  });

  it.each(["/api/dataroom/tok-1/email-code", "/api/dataroom/tok-1/verify-email"])(
    "%s : vérification d'adresse d'une dataroom accessible sans session (revue du 20/12/2026)",
    async (path) => {
      const res = await (proxy as unknown as Handler)(req(path, "POST"));
      expect(res.headers.get("location") ?? "").not.toContain("/login");
    }
  );

  it.each(["/api/webhooks/stripe", "/api/public/siret"])(
    "%s : route publique, aucune limite du proxy",
    async (path) => {
      await (proxy as unknown as Handler)(req(path, "POST"));
      expect(mocks.used).toEqual([]);
    }
  );

  it("limite atteinte : 429 avec Retry-After", async () => {
    mocks.limit.mockResolvedValue({ success: false, reset: Date.now() + 5_000 });
    const res = await (proxy as unknown as Handler)(req("/api/leases", "GET", FULL));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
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

  it.each([
    ["/api/v1/buildings", "GET"],
    ["/api/v1/buildings/b-1", "GET"],
    ["/api/v1/webhooks", "POST"],
    ["/api/v1/webhooks/wh-1", "DELETE"],
  ])("API publique %s (%s) : sans session, ni redirection ni limiteur de session (clé API vérifiée par la route)", async (path, method) => {
    mocks.used.length = 0;
    const res = await (proxy as unknown as Handler)(req(path, method));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
    expect(mocks.used).toEqual([]);
  });

  it("une route d'API interne reste fermée sans session (pas d'ouverture par erreur)", async () => {
    const res = await (proxy as unknown as Handler)(req("/api/buildings", "GET"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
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

  it.each(["/", "/pricing", "/cgu"])(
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

  it.each(["/login", "/signup", "/forgot-password", "/reset-password", "/portal", "/portal/factures", "/dataroom/share/jeton-public", "/transfer/" + "a".repeat(64)])("nonce pour %s", async path => {
    const res = await (proxy as unknown as Handler)(req(path, "GET"));
    expect(res.headers.get("content-security-policy")).toMatch(/script-src 'self' 'nonce-[^']+'/);
  });

  it("espace authentifié : politique à nonce", async () => {
    const res = await (proxy as unknown as Handler)(
      req("/proprietaire", "GET", { user: { id: "u" }, requires2FA: false, twoFactorVerified: true })
    );
    expect(res.headers.get("content-security-policy")).toMatch(/'nonce-[^']+' 'wasm-unsafe-eval' 'strict-dynamic'/);
  });
});
