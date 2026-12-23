import { prisma } from "@/lib/prisma";
import { getPortalSession } from "@/lib/portal-auth";
import { escapeLikeWildcards } from "@/lib/prisma-like";

/**
 * Résolution du locataire d'une session portail.
 *
 * Le JWT portail porte `tenantId` (+ l'email connecté : celui du locataire ou
 * d'un mandataire). Toute page ou route du portail doit partir de CE locataire
 * — jamais d'une recherche par email, qui traverserait les sociétés (un même
 * email peut être locataire chez plusieurs clients de mygestia).
 *
 * Le locataire n'est retenu que si :
 *  - il est actif et non supprimé (`isActive`, `deletedAt: null`) ;
 *  - son accès portail est actif (`TenantPortalAccess.isActive`) : une
 *    révocation par le gestionnaire coupe immédiatement les sessions en cours ;
 *  - l'email de session est toujours habilité : email ou email de facturation
 *    du locataire, ou mandataire avec `canAccessPortal`.
 */

export type PortalSessionLike = { societyId: string; tenantId: string; email: string };

export type PortalTenantContext = {
  tenantId: string;
  societyId: string;
  email: string;
};

export class PortalAccessError extends Error {
  constructor(message = "Accès portail non autorisé") {
    super(message);
    this.name = "PortalAccessError";
  }
}

export async function resolvePortalTenant(
  session: PortalSessionLike | null | undefined
): Promise<PortalTenantContext | null> {
  if (!session?.tenantId || !session.email?.trim() || !session.societyId?.trim()) return null;
  const email = session.email.trim().toLowerCase();

  const tenant = await prisma.tenant.findFirst({
    where: {
      id: session.tenantId,
      societyId: session.societyId,
      isActive: true,
      deletedAt: null,
      portalAccess: { is: { isActive: true } },
    },
    select: {
      id: true,
      societyId: true,
      email: true,
      billingEmail: true,
      mandataires: {
        where: { email: { equals: escapeLikeWildcards(email), mode: "insensitive" }, canAccessPortal: true },
        select: { id: true },
        take: 1,
      },
    },
  });
  if (!tenant || tenant.societyId !== session.societyId || tenant.id !== session.tenantId) return null;

  const isPrincipal =
    tenant.email?.trim().toLowerCase() === email ||
    tenant.billingEmail?.trim().toLowerCase() === email;
  const isMandataire = (tenant.mandataires ?? []).length > 0;
  if (!isPrincipal && !isMandataire) return null;

  return { tenantId: tenant.id, societyId: tenant.societyId, email };
}

/** Locataire de la session portail courante, ou null (session absente, révoquée…). */
export async function getPortalTenant(): Promise<PortalTenantContext | null> {
  const session = await getPortalSession();
  return resolvePortalTenant(session);
}

/** Comme getPortalTenant, mais lève PortalAccessError si l'accès n'est pas valide. */
export async function requirePortalTenant(): Promise<PortalTenantContext> {
  const ctx = await getPortalTenant();
  if (!ctx) throw new PortalAccessError();
  return ctx;
}
