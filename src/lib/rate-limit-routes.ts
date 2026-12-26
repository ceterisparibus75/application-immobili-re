import { isAnalyzeApiRoute } from "@/lib/internal-route-auth";

/**
 * Limiteurs appliqués par le proxy AVANT les retours anticipés des routes publiques
 * (connexion, second facteur, inscription, portail locataire, analyses IA) : sans
 * cela, ces routes sensibles échappaient à toute limitation.
 *
 * Les actions serveur sont envoyées en POST sur le chemin de la page (en-tête
 * Next-Action) : pour les pages, seuls les POST sont comptés.
 */
export type PreAuthRateLimitKind = "cron" | "login" | "2fa" | "signup" | "portal" | "ai" | "auth-api";

export function selectPreAuthRateLimit(
  pathname: string,
  method: string,
  options: { internalCall?: boolean } = {}
): PreAuthRateLimitKind | null {
  if (pathname.startsWith("/api/cron/")) return "cron";
  const isPost = method.toUpperCase() === "POST";

  // Appel interne authentifié par le secret des tâches planifiées (relance horaire
  // `/api/cron/ai-retry`, analyse lancée après un dépôt) : jamais bridé. La relance
  // enchaîne jusqu'à 20 analyses depuis la même adresse et butait sur 5 / minute.
  if (isAnalyzeApiRoute(pathname)) return options.internalCall ? null : "ai";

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

/**
 * Identifiant de l'utilisateur connecté, lu dans la session que NextAuth a déjà
 * décodée et vérifiée dans le proxy (jeton JWT signé, aucune requête en base).
 * Session absente ou à moitié ouverte (second facteur en attente) → null : la
 * requête est alors comptée par adresse IP, avec la limite stricte.
 */
export function rateLimitUserId(session: unknown): string | null {
  if (!session || typeof session !== "object") return null;
  const s = session as { user?: { id?: unknown }; requires2FA?: unknown; twoFactorVerified?: unknown };
  if (s.requires2FA === true && s.twoFactorVerified !== true) return null;
  const id = s.user?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** Clé du compteur des limites préalables : par utilisateur pour les analyses IA, sinon par IP. */
export function preAuthRateLimitKey(
  kind: PreAuthRateLimitKind,
  who: { userId: string | null; ip: string }
): string {
  if (kind === "ai" && who.userId) return `proxy:ai:user:${who.userId}`;
  return `proxy:${kind}:${who.ip}`;
}

/**
 * Limite des autres routes `/api/*` (après les routes publiques, qui ne sont pas
 * concernées : webhooks, tâches planifiées `/api/cron/*`, `/api/public/*` et
 * portail locataire ont leurs propres contrôles).
 *
 * - `api-user` : utilisateur connecté, 60 requêtes / 10 s, clé `user:<id>` (tous
 *   ses onglets et appareils partagent le compteur ; ses collègues derrière la même
 *   adresse ne sont plus comptés avec lui) ;
 * - `api` : sans session complète, 10 requêtes / 10 s par IP ;
 * - `ai` (`/api/ai/*`) : 5 requêtes / minute, par utilisateur s'il est connecté ;
 * - dépôts de fichiers (`/api/storage/*`) : quota API. Enregistrement GED : quota utilisateur distinct.
 */
export type ApiRateLimitKind = "register" | "ai" | "api-user" | "api";

export function selectApiRateLimit(
  pathname: string,
  who: { userId: string | null; ip: string }
): { kind: ApiRateLimitKind; key: string } | null {
  if (!pathname.startsWith("/api/")) return null;
  const userKey = who.userId ? `user:${who.userId}` : null;
  if (pathname.startsWith("/api/ai/")) return { kind: "ai", key: userKey ?? who.ip };
  if (userKey && /^\/api\/documents\/register\/?$/.test(pathname)) return { kind: "register", key: userKey };
  if (userKey) return { kind: "api-user", key: userKey };
  return { kind: "api", key: who.ip };
}
