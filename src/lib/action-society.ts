import { getFullSession } from "@/lib/auth-session";
import { requireSocietyAccess, type SocietyPolicy } from "@/lib/permissions";

export class UnauthenticatedActionError extends Error {
  constructor(message = "Non authentifié") {
    super(message);
    this.name = "UnauthenticatedActionError";
  }
}

export type SocietyActionContext = {
  userId: string;
  societyId: string;
};

/**
 * Helper partagé pour les Server Actions qui opèrent dans le scope
 * d'une société explicite.
 */
export async function requireSocietyActionContext(
  societyId: string,
  requirement: SocietyPolicy
): Promise<SocietyActionContext> {
  // Session à moitié ouverte (2FA en attente) = non authentifiée.
  const session = await getFullSession();
  if (!session?.user?.id) {
    throw new UnauthenticatedActionError();
  }

  await requireSocietyAccess(session.user.id, societyId, requirement);

  return {
    userId: session.user.id,
    societyId,
  };
}

export async function getOptionalSocietyActionContext(
  societyId: string,
  requirement: SocietyPolicy
): Promise<SocietyActionContext | null> {
  // Session à moitié ouverte (2FA en attente) = non authentifiée.
  const session = await getFullSession();
  if (!session?.user?.id) {
    return null;
  }

  try {
    await requireSocietyAccess(session.user.id, societyId, requirement);
  } catch {
    return null;
  }

  return {
    userId: session.user.id,
    societyId,
  };
}
