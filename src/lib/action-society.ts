import { UserRole } from "@/generated/prisma/client";
import { getFullSession } from "@/lib/auth-session";
import { requireSocietyAccess } from "@/lib/permissions";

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
  minRole?: UserRole
): Promise<SocietyActionContext> {
  // Session à moitié ouverte (2FA en attente) = non authentifiée.
  const session = await getFullSession();
  if (!session?.user?.id) {
    throw new UnauthenticatedActionError();
  }

  await requireSocietyAccess(session.user.id, societyId, minRole);

  return {
    userId: session.user.id,
    societyId,
  };
}

export async function getOptionalSocietyActionContext(
  societyId: string,
  minRole?: UserRole
): Promise<SocietyActionContext | null> {
  // Session à moitié ouverte (2FA en attente) = non authentifiée.
  const session = await getFullSession();
  if (!session?.user?.id) {
    return null;
  }

  try {
    await requireSocietyAccess(session.user.id, societyId, minRole);
  } catch {
    return null;
  }

  return {
    userId: session.user.id,
    societyId,
  };
}
