import { trustedIp } from "@/lib/trusted-ip";
import { auth } from "@/lib/auth";
import { isHalfLoggedSession } from "@/lib/auth-jwt";
import { isPublicRoute, shouldRedirectAppHostToWww } from "@/lib/public-routes";
import {
  preAuthRateLimitKey,
  rateLimitUserId,
  selectApiRateLimit,
  selectPreAuthRateLimit,
} from "@/lib/rate-limit-routes";
import { isAnalyzeApiRoute } from "@/lib/internal-route-auth";
import { NextResponse } from "next/server";
import { applyPublicCsp, buildNonceCsp } from "@/lib/csp";

type Limiter = { limit: (key: string) => Promise<{ success: boolean; reset: number }> };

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

  // Doublons app/www : les pages vitrine demandées sur app.mygestia.immo
  // partent en 308 vers www, l'hôte canonique (voir public-routes.ts).
  const requestHostname =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim().split(":")[0] ??
    req.headers.get("host")?.split(":")[0] ??
    req.nextUrl.hostname;
  if (shouldRedirectAppHostToWww(requestHostname, pathname)) {
    const url = req.nextUrl.clone();
    url.hostname = "www.mygestia.immo";
    return NextResponse.redirect(url, 308);
  }

  // Rate limiting des routes sensibles AVANT tout retour anticipé (routes publiques,
  // pages d'authentification, portail) — toujours actif (repli en mémoire sans Redis).
  // Qui compte : l'utilisateur de la session déjà décodée (aucune requête en base), sinon l'IP.
  const ip = trustedIp(req.headers);
  const rateLimitWho = { userId: rateLimitUserId(req.auth), ip: ip ?? "local" };
  let internalCall = false;
  if (isAnalyzeApiRoute(pathname)) {
    const { verifyCronSecret } = await import("@/lib/cron-auth");
    internalCall = verifyCronSecret(req.headers.get("x-cron-secret"));
  }
  const preAuthKind = selectPreAuthRateLimit(pathname, req.method, { internalCall });
  if (!ip && process.env.NODE_ENV === "production" && (preAuthKind || (!rateLimitWho.userId && selectApiRateLimit(pathname, rateLimitWho)))) {
    return NextResponse.json({ error: "Adresse réseau indisponible" }, { status: 503 });
  }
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
    const { success, reset } = await limiters[preAuthKind]().limit(preAuthRateLimitKey(preAuthKind, rateLimitWho));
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
  // Le simulateur est aussi utilisable par un client qui compare une autre formule.
  const isMarketingPage = pathname === "/" ||
    (pathname.startsWith("/pricing") && !/^\/pricing\/solutions\/?$/.test(pathname));

  if ((isAuthPage || isMarketingPage) && req.auth) {
    const authData = req.auth as { requires2FA?: boolean; twoFactorVerified?: boolean };
    // Si 2FA requis et non vérifié, laisser passer vers login/two-factor
    if (authData.requires2FA && !authData.twoFactorVerified) {
      if (pathname === "/login" || pathname.startsWith("/login/two-factor")) {
        return applyPublicCsp(NextResponse.next(), pathname);
      }
    }
    return NextResponse.redirect(new URL("/proprietaire", req.url));
  }

  if (pathname === "/portal" || pathname.startsWith("/portal/") || pathname.startsWith("/dataroom/share/") || /^\/transfer\/[a-f0-9]{64}\/?$/.test(pathname)) {
    const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
    const headers = new Headers(req.headers);
    const policy = buildNonceCsp(nonce);
    headers.set("Content-Security-Policy", policy);
    headers.set("x-nonce", nonce);
    const response = NextResponse.next({ request: { headers } });
    response.headers.set("Content-Security-Policy", policy);
    return response;
  }

  // Routes publiques - pas de verification (liste précise : voir src/lib/public-routes.ts)
  if (
    isPublicRoute(pathname, { allowDebugRoutes: allowDebugRoute })
  ) {
    // Centre d'aide : pages statiques hors du gabarit (app) (src/app/aide), plus besoin de x-pathname.
    return applyPublicCsp(NextResponse.next(), pathname);
  }

  if ((req.auth as { enrollmentRequired?: boolean } | null)?.enrollmentRequired) {
    if (pathname === "/login/enroll") return NextResponse.next();
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "2FA requise" }, { status: 401 });
    return NextResponse.redirect(new URL("/login/enroll", req.url));
  }

  // Page 2FA - accessible uniquement si session partielle avec 2FA requis
  if (pathname.startsWith("/login/two-factor")) {
    if (!req.auth) {
      return NextResponse.redirect(new URL("/login", req.url));
    }
    if (!(req.auth as { requires2FA?: boolean }).requires2FA) {
      return NextResponse.redirect(new URL("/proprietaire", req.url));
    }
    return applyPublicCsp(NextResponse.next(), pathname);
  }

  // Rate limiting des autres routes API (les routes d'authentification, du portail
  // et d'analyse sont limitées plus haut ; webhooks, tâches planifiées et API
  // publique sont des routes publiques, sorties avant) — toujours actif (repli en
  // mémoire sans Redis). Politique : src/lib/rate-limit-routes.ts (selectApiRateLimit).
  const apiLimit = selectApiRateLimit(pathname, rateLimitWho);
  if (apiLimit) {
    const rl = await import("@/lib/rate-limit");
    const limiters: Record<typeof apiLimit.kind, () => Limiter> = {
      ai: rl.getAIRatelimit,
      "api-user": rl.getUserApiRatelimit,
      api: rl.getApiRatelimit,
    };
    const { success, reset } = await limiters[apiLimit.kind]().limit(apiLimit.key);
    if (!success) return tooManyRequests(reset);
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
  const cspValue = buildNonceCsp(nonce, process.env.TRANSFERS_ENABLED === "true" ? process.env.NEXT_PUBLIC_SUPABASE_URL : undefined);

  // Injecter les headers dans la requete (accessibles via headers() dans les Server Components)
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-pathname", pathname);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", cspValue);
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
