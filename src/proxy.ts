import { auth } from "@/lib/auth";
import { isHalfLoggedSession } from "@/lib/auth-jwt";
import { isPublicRoute } from "@/lib/public-routes";
import { selectPreAuthRateLimit } from "@/lib/rate-limit-routes";
import { NextResponse } from "next/server";

type Limiter = { limit: (key: string) => Promise<{ success: boolean; reset: number }> };

function clientIp(req: Request): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "127.0.0.1"
  );
}

function tooManyRequests(reset: number): Response {
  const retryAfterSeconds = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
  return new Response(
    JSON.stringify({ error: { code: "RATE_LIMIT", message: "Trop de requêtes. Réessayez dans quelques secondes." } }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": String(retryAfterSeconds),
      },
    }
  );
}

export default auth(async (req) => {
  const { pathname } = req.nextUrl;

  // Rate limiting des routes sensibles AVANT tout retour anticipé (routes publiques,
  // pages d'authentification, portail) — toujours actif (repli en mémoire sans Redis).
  const preAuthKind = selectPreAuthRateLimit(pathname, req.method);
  if (preAuthKind) {
    const rl = await import("@/lib/rate-limit");
    const limiters: Record<typeof preAuthKind, () => Limiter> = {
      login: rl.getLoginRatelimit,
      "2fa": rl.get2FARatelimit,
      signup: rl.getSignupRatelimit,
      portal: rl.getPortalRatelimit,
      ai: rl.getAIRatelimit,
      "auth-api": rl.getApiRatelimit,
    };
    // Clé préfixée : indépendante des compteurs tenus par les routes elles-mêmes.
    const { success, reset } = await limiters[preAuthKind]().limit(`proxy:${preAuthKind}:${clientIp(req)}`);
    if (!success) return tooManyRequests(reset);
  }

  const allowDebugRoute = process.env.NODE_ENV === "development";

  // Pages auth (signup, login, forgot-password, reset-password)
  // Si l'utilisateur est déjà connecté → rediriger vers /dashboard
  const isAuthPage =
    pathname.startsWith("/signup") ||
    pathname === "/login" ||
    pathname.startsWith("/forgot-password") ||
    pathname.startsWith("/reset-password");

  // Pages marketing (landing, pricing) : rediriger les utilisateurs connectés vers /dashboard
  const isMarketingPage = pathname === "/" || pathname.startsWith("/pricing");

  if ((isAuthPage || isMarketingPage) && req.auth) {
    const authData = req.auth as { requires2FA?: boolean; twoFactorVerified?: boolean };
    // Si 2FA requis et non vérifié, laisser passer vers login/two-factor
    if (authData.requires2FA && !authData.twoFactorVerified) {
      if (pathname === "/login" || pathname.startsWith("/login/two-factor")) {
        return NextResponse.next();
      }
    }
    return NextResponse.redirect(new URL("/proprietaire", req.url));
  }

  // Routes publiques - pas de verification (liste précise : voir src/lib/public-routes.ts)
  if (
    isPublicRoute(pathname, { allowDebugRoutes: allowDebugRoute })
  ) {
    if (pathname.startsWith("/aide")) {
      const requestHeaders = new Headers(req.headers);
      requestHeaders.set("x-pathname", pathname);
      return NextResponse.next({ request: { headers: requestHeaders } });
    }
    return NextResponse.next();
  }

  // Portail locataire - auth geree par JWT portail, pas NextAuth
  if (pathname.startsWith("/portal") || pathname.startsWith("/api/portal")) {
    return NextResponse.next();
  }

  // Page 2FA - accessible uniquement si session partielle avec 2FA requis
  if (pathname.startsWith("/login/two-factor")) {
    if (!req.auth) {
      return NextResponse.redirect(new URL("/login", req.url));
    }
    if (!(req.auth as { requires2FA?: boolean }).requires2FA) {
      return NextResponse.redirect(new URL("/proprietaire", req.url));
    }
    return NextResponse.next();
  }

  // Rate limiting des autres routes API (les routes d'authentification, du portail
  // et d'analyse sont limitées plus haut) — toujours actif (repli en mémoire sans Redis).
  {
    const { getApiRatelimit, getAIRatelimit } = await import("@/lib/rate-limit");
    let limiter: Limiter | undefined;
    if (pathname.startsWith("/api/ai/")) {
      limiter = getAIRatelimit();
    } else if (
      pathname.startsWith("/api/") &&
      !pathname.startsWith("/api/storage/") &&
      !pathname.startsWith("/api/documents/register")
    ) {
      limiter = getApiRatelimit();
    }
    if (limiter) {
      const { success, reset } = await limiter.limit(clientIp(req));
      if (!success) return tooManyRequests(reset);
    }
  }

  // Toutes les autres routes : authentification requise
  if (!req.auth) {
    const loginUrl = new URL("/login", req.url);
    loginUrl.searchParams.set("callbackUrl", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Session à moitié ouverte (second facteur en attente) : aucun accès à l'espace
  // authentifié — 401 pour l'API, page de saisie du code pour le reste.
  if (isHalfLoggedSession(req.auth)) {
    if (pathname.startsWith("/api/")) {
      return new Response(
        JSON.stringify({ error: "Vérification en deux étapes requise" }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }
    return NextResponse.redirect(new URL("/login/two-factor", req.url));
  }

  // Lire la societe active depuis le cookie
  const activeSocietyId = req.cookies.get("active-society-id")?.value;

  // Les routes de fichiers binaires (storage/view, invoices PDF) n'ont pas besoin de CSP
  // La CSP interfere avec le lecteur PDF integre du navigateur dans les iframes
  const isBinaryRoute =
    pathname.startsWith("/api/storage/view") ||
    pathname.match(/\/api\/invoices\/[^/]+\/pdf/) ||
    pathname === "/api/invoices/preview-pdf";
  if (isBinaryRoute) {
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set("x-pathname", pathname);
    if (activeSocietyId) {
      requestHeaders.set("x-society-id", activeSocietyId);
    }
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // Generer un nonce unique par requete pour Content-Security-Policy
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const cspValue = [
    "default-src 'self'",
    // 'wasm-unsafe-eval' est requis par @react-pdf/renderer côté client
    // (Yoga layout engine compile un module WebAssembly). Ce token CSP3
    // autorise uniquement l'instantiation WebAssembly, sans réactiver eval().
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval' 'strict-dynamic' https://static.zdassets.com https://*.zendesk.com https://*.zopim.com`,
    // 'unsafe-inline' est ignoré dès qu'un nonce est présent dans le source-list
    // (spec CSP3). Radix UI / @react-pdf / tooltips injectent des styles inline
    // sans nonce — on garde donc 'unsafe-inline' seul pour les styles. Le risque
    // d'injection XSS reste contenu par strict-dynamic + nonce sur script-src.
    `style-src 'self' 'unsafe-inline'`,
    "img-src 'self' blob: data: https:",
    "font-src 'self' https://static.zdassets.com",
    // blob: est requis pour l'aperçu PDF client-side de @react-pdf/renderer
    // (PDFViewer génère un blob et l'affiche dans un <iframe>) et pour Chrome
    // qui utilise <embed> pour rendre le PDF à l'intérieur de l'iframe.
    "object-src 'self' blob:",
    "frame-src 'self' blob: https://*.zendesk.com",
    "connect-src 'self' https://*.zendesk.com https://*.zopim.com wss://*.zendesk.com wss://*.zopim.com https://ekr.zdassets.com",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "upgrade-insecure-requests",
  ].join("; ");

  // Injecter les headers dans la requete (accessibles via headers() dans les Server Components)
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-pathname", pathname);
  requestHeaders.set("x-nonce", nonce);
  if (activeSocietyId) {
    requestHeaders.set("x-society-id", activeSocietyId);
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  // CSP est un header de reponse
  response.headers.set("Content-Security-Policy", cspValue);

  return response;
});

export const config = {
  matcher: [
    /*
     * Match toutes les routes sauf :
     * - _next/static, _next/image
     * - favicon.ico, sitemap.xml, robots.txt
     * - fichiers statiques (images, etc.)
     */
    "/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt|.*\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
