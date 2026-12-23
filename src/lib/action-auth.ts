import { getFullSession } from "@/lib/auth-session";
import { auth } from "@/lib/auth";
import { UnauthenticatedActionError } from "@/lib/action-society";
import { isHalfLoggedSession } from "@/lib/auth-jwt";

type AuthSession = {
  user: {
    id: string;
  };
  requires2FA?: boolean;
  twoFactorVerified?: boolean;
  twoFactorNonce?: string;
};

export type AuthenticatedActionContext = {
  userId: string;
  session: AuthSession;
};

/**
 * Session complète uniquement : une session « à moitié ouverte » (mot de passe vérifié,
 * second facteur en attente) est traitée comme non authentifiée.
 */
export async function requireAuthenticatedActionContext(allowEnrollment = false): Promise<AuthenticatedActionContext> {
  const session = allowEnrollment ? await auth() : await getFullSession();
  const enrolling = allowEnrollment && (session as { enrollmentRequired?: boolean } | null)?.enrollmentRequired === true && !session?.twoFactorNonce;
  if (!session?.user?.id || (allowEnrollment && isHalfLoggedSession(session) && !enrolling)) {
    throw new UnauthenticatedActionError();
  }

  return {
    userId: session.user.id,
    session,
  };
}

export async function getOptionalAuthenticatedActionContext(): Promise<AuthenticatedActionContext | null> {
  const session = await getFullSession();
  if (!session?.user?.id) {
    return null;
  }

  return {
    userId: session.user.id,
    session,
  };
}

/**
 * Réservé à l'action qui vérifie le second facteur (completeTwoFactorLogin) :
 * exige une session à moitié ouverte, et rien d'autre.
 */
export async function requirePendingTwoFactorActionContext(): Promise<
  AuthenticatedActionContext & { twoFactorNonce: string }
> {
  const session = await auth();
  if (!session?.user?.id || !isHalfLoggedSession(session) || !session.twoFactorNonce) {
    throw new UnauthenticatedActionError();
  }

  return {
    userId: session.user.id,
    session,
    twoFactorNonce: session.twoFactorNonce,
  };
}
