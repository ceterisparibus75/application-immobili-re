import { preview92, previewRoute } from "@/lib/reprise-preview";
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
  if (preview92() && !previewRoute(req.method, pathname)) {
    return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const cleanHeaders = new Headers(req.headers);
  for (const header of ["x-society-id", "x-nonce", "x-pathname", "content-security-policy"]) cleanHeaders.delete(header);
  function noncePage() {
    const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
    const policy = buildNonceCsp(nonce);
    cleanHeaders.set("Content-Security-Policy", policy);
    cleanHeaders.set("x-nonce", nonce);
    const response = NextResponse.next({ request: { headers: cleanHeaders } });
    response.headers.set("Content-Security-Policy", policy);
    return response;
  }

  // Doublons app/www : les pages vitrine demandées sur app.mygestia.immo
  // partent en 308 vers www, l'hôte canonique (voir public-routes.ts).
  const requestHostname =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim().split(":")[0] ??
    req.headers.get("host")?.split(":")[0] ??
    req.nextUrl.hostname;
  // Auth.js peut réécrire req.url vers www. Garder la session Drive sur
  // l’hôte applicatif, sans interpoler un en-tête dans la destination.
  const driveBase = requestHostname === "app.mygestia.immo" ? "https://app.mygestia.immo" : req.url;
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
  // Budget commun à tous les POST de pages avant authentification, y compris les formulaires sans Next-Action.
  if (!rateLimitWho.userId && req.method === "POST" && !pathname.startsWith("/api/")) {
    if (!ip && process.env.NODE_ENV === "production") return new Response(null, { status: 503 });
    const { getSignupRatelimit } = await import("@/lib/rate-limit");
    const result = await getSignupRatelimit().limit(`page-action:${rateLimitWho.ip}`);
    if (!result.success) return tooManyRequests(result.reset);
  }
  if (rateLimitWho.userId && req.method === "POST" && req.headers.has("next-action")) {
    const { getUserApiRatelimit } = await import("@/lib/rate-limit");
    const quota = await getUserApiRatelimit().limit(`actions:${rateLimitWho.userId}`);
    if (!quota.success) return tooManyRequests(quota.reset);
  }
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
      cron: rl.getCronRatelimit,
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
        return noncePage();
      }
    }
    if (pathname === "/login" && req.nextUrl.searchParams.get("callbackUrl") === "/documents/drive") {
      return NextResponse.redirect(new URL("/documents/drive", driveBase));
    }
    return NextResponse.redirect(new URL("/proprietaire", req.url));
  }

  if (pathname === "/portal" || pathname.startsWith("/portal/") || pathname.startsWith("/dataroom/share/") || /^\/transfer\/[a-f0-9]{64}\/?$/.test(pathname)) {
    return noncePage();
  }

  // Routes publiques - pas de verification (liste précise : voir src/lib/public-routes.ts)
  if (
    isPublicRoute(pathname, { allowDebugRoutes: allowDebugRoute })
  ) {
    if (isAuthPage) return noncePage();
    return applyPublicCsp(NextResponse.next({ request: { headers: cleanHeaders } }), pathname);
  }

  if ((req.auth as { enrollmentRequired?: boolean } | null)?.enrollmentRequired) {
    if (pathname === "/login/enroll") return noncePage();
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
    return noncePage();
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
      register: rl.getDocumentRegisterRatelimit,
      "api-user": rl.getUserApiRatelimit,
      api: rl.getApiRatelimit,
    };
    const { success, reset } = await limiters[apiLimit.kind]().limit(apiLimit.key);
    if (!success) return tooManyRequests(reset);
  }

  // Le retour bancaire peut arriver après l’expiration de la session.
  // Aucun paramètre bancaire ne transite dans les URLs de connexion ou de 2FA.
  const resume = "/banque/reprise";
  const cookie = "powens-return";
  if (pathname === "/api/banque/callback" && req.method === "GET" && (!req.auth || isHalfLoggedSession(req.auth))) {
    const state = req.nextUrl.searchParams.get("state") ?? "";
    const id = req.nextUrl.searchParams.get("connection_id");
    if (!/^[a-zA-Z0-9_-]{1,128}\.[a-f0-9]{64}$/.test(state) || (id && !/^[a-zA-Z0-9_-]{1,128}$/.test(id))) {
      return NextResponse.redirect(new URL("/banque?error=invalid_state", req.url));
    }
    const response = NextResponse.redirect(new URL(resume, req.url));
    response.cookies.set(cookie, state + ":" + (id ?? ""), {
      httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:", path: resume, maxAge: 1800,
    });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  // Conserver uniquement la référence du débit lors des deux redirections
  // (connexion puis première sélection de société).
  const transaction = /^\/banque\/[^/]+\/rapprochement$/.test(pathname)
    ? req.nextUrl.searchParams.get("transaction")
    : null;
  const returnPath = transaction && /^[a-zA-Z0-9_-]{1,128}$/.test(transaction)
    ? pathname + "?transaction=" + transaction
    : pathname;

  // Toutes les autres routes : authentification requise
  if (!req.auth) {
    const loginUrl = new URL("/login", pathname === "/documents/drive" ? driveBase : req.url);
    loginUrl.searchParams.set("callbackUrl", returnPath);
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
    if (pathname === "/documents/drive") {
      return NextResponse.redirect(new URL("/login/two-factor?resume=drive", driveBase));
    }
    return NextResponse.redirect(new URL(pathname === resume ? "/login/two-factor?resume=powens" : "/login/two-factor", req.url));
  }

  if (pathname === resume) {
    const [state, id] = (req.cookies.get(cookie)?.value ?? "").split(":");
    const target = new URL("/api/banque/callback", req.url);
    target.searchParams.set("state", state);
    if (id) target.searchParams.set("connection_id", id);
    const response = NextResponse.redirect(target);
    response.cookies.set(cookie, "", { path: resume, maxAge: 0 });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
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
    const requestHeaders = cleanHeaders;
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
  const requestHeaders = cleanHeaders;
  requestHeaders.set("x-pathname", returnPath);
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

// Les extensions des paramètres dynamiques ne changent jamais la politique d'accès.
export const config = {
  matcher: [
    "/((?!_next/static/|_next/image$|favicon[.]ico$|sitemap[.]xml$|robots[.]txt$|icons/[^/]+[.]png$|aide/screenshots/[^/]+[.]png$|(?:file|globe|next|vercel|window|logo-mygestia-sombre)[.]svg$|logo-mygestia[.](?:svg|png)$|og-image[.]png$).*)",
  ],
};
