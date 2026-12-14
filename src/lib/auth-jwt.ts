import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import type { Session } from "next-auth";
import type { JWT } from "next-auth/jwt";

/**
 * Callbacks JWT/session de NextAuth, extraits pour être testables.
 *
 * Sécurité 2FA : le client peut appeler POST /api/auth/session avec n'importe quel
 * corps, qui arrive dans le callback jwt (trigger "update"). Aucune donnée client
 * n'est donc recopiée dans le jeton : seule une preuve signée côté serveur
 * (HMAC AUTH_SECRET, liée à l'utilisateur et au nonce aléatoire du jeton, à durée
 * de vie courte) produite par completeTwoFactorLogin après vérification du code
 * permet de passer twoFactorVerified à true.
 */

const PROOF_PURPOSE = "2fa-ok";
export const TWO_FACTOR_PROOF_TTL_MS = 60_000;

function getSecret(): string | null {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  return secret && secret.length > 0 ? secret : null;
}

function sign(userId: string, nonce: string, expiresAt: number, secret: string): string {
  return createHmac("sha256", secret)
    .update(`${PROOF_PURPOSE}:${userId}:${nonce}:${expiresAt}`)
    .digest("base64url");
}

export function generateTwoFactorNonce(): string {
  return randomBytes(24).toString("base64url");
}

/** Preuve signée côté serveur que l'utilisateur a passé le second facteur. */
export function createTwoFactorProof(userId: string, nonce: string, now = Date.now()): string {
  const secret = getSecret();
  if (!secret) throw new Error("AUTH_SECRET manquant");
  const expiresAt = now + TWO_FACTOR_PROOF_TTL_MS;
  return `${expiresAt}.${sign(userId, nonce, expiresAt, secret)}`;
}

export function verifyTwoFactorProof(
  proof: unknown,
  userId: string | undefined,
  nonce: string | undefined,
  now = Date.now(),
): boolean {
  if (typeof proof !== "string" || !userId || !nonce) return false;
  const secret = getSecret();
  if (!secret) return false;
  const dot = proof.indexOf(".");
  if (dot <= 0) return false;
  const expiresAt = Number(proof.slice(0, dot));
  if (!Number.isFinite(expiresAt) || expiresAt < now || expiresAt > now + TWO_FACTOR_PROOF_TTL_MS) {
    return false;
  }
  const expected = Buffer.from(sign(userId, nonce, expiresAt, secret));
  const received = Buffer.from(proof.slice(dot + 1));
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

/** Session à moitié ouverte : mot de passe vérifié, second facteur pas encore. */
export function isHalfLoggedSession(session: unknown): boolean {
  if (!session || typeof session !== "object") return false;
  const s = session as { requires2FA?: unknown; twoFactorVerified?: unknown };
  return s.requires2FA === true && s.twoFactorVerified !== true;
}

type JwtParams = {
  token: JWT;
  user?: { id?: string; requires2FA?: boolean } | null;
  trigger?: "signIn" | "signUp" | "update";
  session?: unknown;
};

export function jwtCallback({ token, user, trigger, session }: JwtParams): JWT {
  if (trigger === "update") {
    // Les données envoyées par le client ne sont JAMAIS recopiées dans le jeton.
    const proof =
      session && typeof session === "object"
        ? (session as { twoFactorProof?: unknown }).twoFactorProof
        : undefined;
    if (
      token.requires2FA === true &&
      token.twoFactorVerified !== true &&
      verifyTwoFactorProof(proof, token.id, token.twoFactorNonce)
    ) {
      token.requires2FA = false;
      token.twoFactorVerified = true;
      delete token.twoFactorNonce;
    }
    return token;
  }

  if (user) {
    token.id = user.id;
    if (user.requires2FA === true) {
      token.requires2FA = true;
      token.twoFactorVerified = false;
      token.twoFactorNonce = generateTwoFactorNonce();
    } else {
      delete token.requires2FA;
      delete token.twoFactorVerified;
      delete token.twoFactorNonce;
    }
  }

  return token;
}

export function sessionCallback({ session, token }: { session: Session; token: JWT }): Session {
  if (session.user && token.id) {
    session.user.id = token.id;
  }
  const halfLogged = token.requires2FA === true && token.twoFactorVerified !== true;
  // Object.assign évite le conflit de types strict de NextAuth v5
  return Object.assign(session, {
    requires2FA: (token.requires2FA ?? false) as boolean,
    twoFactorVerified: (token.twoFactorVerified ?? false) as boolean,
    // Nonce public (sans valeur sans AUTH_SECRET), lié au jeton : permet à l'action
    // serveur de signer une preuve qui ne vaut que pour cette session.
    ...(halfLogged && token.twoFactorNonce ? { twoFactorNonce: token.twoFactorNonce } : {}),
  });
}
