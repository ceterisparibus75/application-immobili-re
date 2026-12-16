/**
 * Cookie de la société active (`active-society-id`) : nom, options et lecture,
 * partagés par le serveur (actions, route d'amorçage) et le client
 * (`SocietyProvider`). Aucun import serveur : utilisable des deux côtés.
 */
export const ACTIVE_SOCIETY_COOKIE = "active-society-id";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Options du cookie posé côté serveur (`cookies().set`, `response.cookies.set`). */
export const ACTIVE_SOCIETY_COOKIE_OPTIONS = {
  path: "/",
  maxAge: ONE_YEAR_SECONDS,
  sameSite: "lax" as const,
  secure: true,
  httpOnly: false, // le SocietyProvider le lit côté client
};

/** Chaîne à affecter à `document.cookie` pour sélectionner une société. */
export function activeSocietyCookieString(societyId: string): string {
  return `${ACTIVE_SOCIETY_COOKIE}=${societyId};path=/;max-age=${ONE_YEAR_SECONDS};SameSite=Lax;Secure`;
}

/** Lit l'identifiant de la société active dans une chaîne `document.cookie`. */
export function readActiveSocietyCookie(cookieString: string): string | null {
  const prefix = `${ACTIVE_SOCIETY_COOKIE}=`;
  const row = cookieString.split("; ").find((r) => r.startsWith(prefix));
  const value = row?.slice(prefix.length);
  return value ? value : null;
}

/**
 * Société active : celle du cookie si l'utilisateur en est membre, sinon la
 * première de la liste (ou aucune).
 */
export function resolveActiveSociety<T extends { id: string }>(
  societies: readonly T[],
  cookieSocietyId: string | null
): T | null {
  if (cookieSocietyId) {
    const found = societies.find((s) => s.id === cookieSocietyId);
    if (found) return found;
  }
  return societies[0] ?? null;
}
