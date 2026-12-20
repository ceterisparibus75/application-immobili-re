import { isAnalyzeApiRoute } from "@/lib/internal-route-auth";
import { SEO_LANDING_SLUGS } from "@/lib/seo-landings";

/**
 * Routes que le proxy laisse passer sans session NextAuth complète.
 *
 * Chaque exception doit viser précisément une page ou une route qui gère elle-même
 * son accès : jamais un préfixe qui couvrirait aussi des pages de l'espace (app)
 * (ex. `/dataroom/<id>` est une page authentifiée ; seul `/dataroom/share/<jeton>`
 * est public).
 */
export function isPublicRoute(pathname: string, options: { allowDebugRoutes?: boolean } = {}): boolean {
  if (pathname.startsWith("/api/debug")) return options.allowDebugRoutes === true;

  // Routes d'analyse : appel interne (secret cron) OU session complète exigée par la route
  // elle-même (requireActiveSocietyRouteContext refuse une session à moitié ouverte).
  if (isAnalyzeApiRoute(pathname)) return true;

  // API publique v1 (offre Enterprise) : authentifiée par clé API dans chaque route
  // (`withPublicApi` / `authenticatePublicApiRequest`, src/lib/public-api/auth.ts),
  // jamais par la session ; limitée par clé dans la route. `/api/v1/openapi`
  // accepte une session complète OU une clé valide.
  if (pathname.startsWith("/api/v1/")) return true;

  // Data room partagée par lien : page publique /dataroom/share/<jeton> et route /api/dataroom/<jeton>.
  if (/^\/dataroom\/share\/[^/]+\/?$/.test(pathname)) return true;
  if (/^\/api\/dataroom\/[^/]+\/?$/.test(pathname)) return true;
  // Vérification de l'adresse du visiteur (mode « E-mail requis », 20/12/2026) :
  // deux chemins exacts, authentifiés par le jeton de partage dans la route.
  if (/^\/api\/dataroom\/[^/]+\/(email-code|verify-email)\/?$/.test(pathname)) return true;

  if (
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/sw.js" ||
    // Tunnel Sentry (tunnelRoute de next.config.ts) : les erreurs des pages publiques
    // (connexion comprise) étaient redirigées vers /login et perdues.
    pathname === "/api/security-health" ||
    pathname === "/api/bank-job-health" ||
    pathname === "/monitoring" ||
    pathname === "/offline.html" ||
    // Fichiers publics servis à la racine : manifeste PWA et présentation pour les robots d'IA.
    pathname === "/manifest.json" ||
    pathname === "/llms.txt" ||
    pathname === "/llms-full.txt" ||
    // Fichier clé IndexNow (signalement Bing/Yandex), chemin exact.
    pathname === "/ebcd5a7c78464730554259ac1ec99c74.txt" ||
    // Page « À propos » du site vitrine (chemin exact).
    pathname === "/a-propos" ||
    // Pages d'arrivée du programme pilote (campagnes, noindex) : chemins exacts.
    pathname === "/pilote" ||
    pathname === "/pilote/sci" ||
    pathname === "/contact" ||
    pathname.startsWith("/contact/")
  ) {
    return true;
  }

  // Pages de référencement (« /logiciel-… ») : chemins exacts, jamais un préfixe.
  if ((SEO_LANDING_SLUGS as readonly string[]).includes(pathname.replace(/^\/|\/$/g, ""))) {
    return true;
  }

  const publicPrefixes = [
    "/signup",
    "/forgot-password",
    "/reset-password",
    "/locaux",
    "/mentions-legales",
    "/politique-confidentialite",
    "/cgu",
    "/cgv",
    "/dpa",
    "/pricing",
    "/securite",
    "/presse",
    "/recrutement",
    "/blog",
    "/aide",
    "/api/public",
    "/api/auth",
    "/api/webhooks",
    "/api/cron",
    "/_next",
    "/favicon",
  ];
  return publicPrefixes.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Pages vitrine servies aussi sur app.mygestia.immo : doublons signalés par
 * Search Console (« page en double sans URL canonique »). Sur le sous-domaine
 * app, on redirige ces chemins en 308 vers www, l'hôte canonique du site
 * vitrine. Les routes d'authentification, le portail, l'API et l'espace
 * connecté restent sur app.
 */
export function shouldRedirectAppHostToWww(hostname: string, pathname: string): boolean {
  if (hostname !== "app.mygestia.immo") return false;
  if ((SEO_LANDING_SLUGS as readonly string[]).includes(pathname.replace(/^\/|\/$/g, ""))) {
    return true;
  }
  const marketingPrefixes = [
    "/blog",
    "/aide",
    "/pricing",
    "/securite",
    "/contact",
    "/a-propos",
    "/pilote",
    "/locaux",
    "/presse",
    "/recrutement",
    "/mentions-legales",
    "/politique-confidentialite",
    "/cgu",
    "/cgv",
    "/dpa",
    "/llms.txt",
    "/llms-full.txt",
  ];
  return marketingPrefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}
