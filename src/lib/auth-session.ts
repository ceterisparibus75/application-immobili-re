import type { Session } from "next-auth";
import { auth } from "@/lib/auth";
import { isHalfLoggedSession } from "@/lib/auth-jwt";

/**
 * Session complète uniquement. Une session « à moitié ouverte » (mot de passe vérifié,
 * second facteur en attente) est traitée comme absente : renvoie `null`.
 *
 * À utiliser à la place de `auth()` partout où l'accès est décidé (pages, routes,
 * helpers). Seule la vérification du second facteur (`requirePendingTwoFactorActionContext`)
 * lit la session à moitié ouverte.
 */
export async function getFullSession(): Promise<Session | null> {
  const session = await auth();
  if (!session?.user?.id || isHalfLoggedSession(session)) return null;
  return session;
}
