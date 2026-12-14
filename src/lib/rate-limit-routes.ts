import { isAnalyzeApiRoute } from "@/lib/internal-route-auth";

/**
 * Limiteurs appliqués par le proxy AVANT les retours anticipés des routes publiques
 * (connexion, second facteur, inscription, portail locataire, analyses IA) : sans
 * cela, ces routes sensibles échappaient à toute limitation.
 *
 * Les actions serveur sont envoyées en POST sur le chemin de la page (en-tête
 * Next-Action) : pour les pages, seuls les POST sont comptés.
 */
export type PreAuthRateLimitKind = "login" | "2fa" | "signup" | "portal" | "ai" | "auth-api";

export function selectPreAuthRateLimit(pathname: string, method: string): PreAuthRateLimitKind | null {
  const isPost = method.toUpperCase() === "POST";

  if (isAnalyzeApiRoute(pathname)) return "ai";

  if (pathname === "/api/portal/login" || pathname === "/api/portal/activate") {
    return isPost ? "portal" : null;
  }

  if (!isPost) return null;

  if (pathname === "/login/two-factor" || pathname.startsWith("/login/two-factor/")) return "2fa";
  if (pathname === "/login" || pathname === "/api/auth/callback/credentials") return "login";
  if (pathname === "/api/auth/forgot-password" || pathname === "/api/auth/reset-password") return "login";
  if (pathname === "/signup" || pathname.startsWith("/signup/")) return "signup";
  if (pathname === "/forgot-password" || pathname === "/reset-password") return "login";
  if (pathname.startsWith("/api/auth/")) return "auth-api";

  return null;
}
