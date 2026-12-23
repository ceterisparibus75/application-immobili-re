import { UserRole } from "@/generated/prisma/client";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { isHalfLoggedSession } from "@/lib/auth-jwt";
import { ForbiddenError, requireSocietyAccess, requireSocietyMembership, type SocietyPolicy } from "@/lib/permissions";

/**
 * Retourne la société active si elle existe et si l'utilisateur y a bien accès.
 * Renvoie `null` si aucune société n'est sélectionnée ou si l'accès est refusé.
 */
export async function getOptionalAccessibleActiveSocietyId(
  userId: string,
  requirement: SocietyPolicy
): Promise<string | null> {
  const cookieStore = await cookies();
  const societyId = cookieStore.get("active-society-id")?.value;

  if (!societyId) {
    return null;
  }

  try {
    await requireSocietyAccess(userId, societyId, requirement);
    return societyId;
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return null;
    }
    throw error;
  }
}

/**
 * Garde des pages serveur de l'espace (app) : valide la société active lue
 * dans l'en-tête `x-society-id` ou le cookie `active-society-id`.
 *
 * La vérification d'appartenance de la layout (app) ne suffit pas : lors d'une
 * navigation côté client (requête RSC), Next.js peut ne rendre que le segment
 * de la page, sans repasser par la layout. Chaque page qui interroge la base
 * avec l'identifiant de société issu du cookie doit donc le valider elle-même.
 *
 * - aucune société sélectionnée → redirection vers /societes ;
 * - pas de session → redirection vers /login ;
 * - société dont l'utilisateur n'est pas membre (cookie forgé ou périmé) → 404.
 */
export async function requirePageSocietyAccess(
  societyId: string | null | undefined,
  requirement?: UserRole | SocietyPolicy
): Promise<string> {
  return (await requirePageSocietyContext(societyId, requirement)).societyId;
}

export async function requirePageSocietyContext(
  societyId: string | null | undefined,
  requirement?: UserRole | SocietyPolicy
) {
  if (!societyId) {
    redirect("/societes");
  }

  const session = await auth();
  // Session à moitié ouverte : le second facteur doit d'abord être vérifié.
  if (isHalfLoggedSession(session)) {
    redirect("/login/two-factor");
  }
  const userId = session?.user?.id;
  if (!userId) {
    redirect("/login");
  }

  try {
    const access = typeof requirement === "object"
      ? await requireSocietyAccess(userId, societyId, requirement)
      : await requireSocietyMembership(userId, societyId, requirement);
    return { societyId, userId, access };
  } catch (error) {
    if (error instanceof ForbiddenError) {
      notFound();
    }
    throw error;
  }
}
