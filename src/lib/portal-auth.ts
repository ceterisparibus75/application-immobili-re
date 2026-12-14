import { createHmac } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { env } from "@/lib/env";

/** Libellé de dérivation : la clé du portail n'est jamais AUTH_SECRET lui-même. */
const PORTAL_KEY_LABEL = "mygestia:portal-session-jwt:v1";

function requireAuthSecret(): string {
  const secret = env.AUTH_SECRET;
  if (!secret) {
    throw new Error("AUTH_SECRET est requis pour l'authentification du portail");
  }
  return secret;
}

/**
 * Clé de signature des sessions portail : HMAC-SHA256(AUTH_SECRET, libellé).
 * Séparée de la clé NextAuth et des autres signatures fondées sur AUTH_SECRET,
 * un jeton signé pour un autre usage ne peut pas servir de session portail.
 */
export function getPortalSigningKey(): Uint8Array {
  return new Uint8Array(createHmac("sha256", requireAuthSecret()).update(PORTAL_KEY_LABEL).digest());
}

/**
 * Transition : les sessions émises avant la dérivation (signées avec AUTH_SECRET
 * brut, 24 h au plus) restent acceptées jusqu'à leur expiration, à condition
 * d'avoir été émises avant cette date. Au-delà, plus aucun jeton ancien n'est valide.
 */
const LEGACY_PORTAL_TOKEN_ISSUED_BEFORE = Date.UTC(2027, 0, 15);

function getLegacyPortalSecret(): Uint8Array {
  return new TextEncoder().encode(requireAuthSecret());
}
const COOKIE_NAME = "portal-token";
const TOKEN_EXPIRY = "24h";

interface PortalSession {
  tenantId: string;
  email: string;
}

/**
 * Crée un JWT pour une session portail locataire et le stocke en cookie.
 */
export async function createPortalSession(tenantId: string, email: string): Promise<void> {
  const token = await new SignJWT({ tenantId, email: email.toLowerCase() })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setIssuer("portal")
    .setExpirationTime(TOKEN_EXPIRY)
    .sign(getPortalSigningKey());

  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 24 * 60 * 60, // 24h
    path: "/",
  });
}

/**
 * Vérifie le JWT portail depuis les cookies.
 * Retourne la session ou null si invalide/absent.
 */
export async function getPortalSession(): Promise<PortalSession | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(COOKIE_NAME)?.value;
    if (!token) return null;

    const payload = await verifyPortalToken(token);
    if (!payload) return null;

    if (!payload.tenantId || typeof payload.tenantId !== "string") return null;
    if (!payload.email || typeof payload.email !== "string") return null;

    return { tenantId: payload.tenantId, email: payload.email };
  } catch {
    return null;
  }
}

/** Vérifie un jeton portail (clé dérivée, ou ancienne clé pendant la transition). */
export async function verifyPortalToken(token: string): Promise<Record<string, unknown> | null> {
  try {
    const { payload } = await jwtVerify(token, getPortalSigningKey(), { issuer: "portal" });
    return payload;
  } catch {
    // Jeton émis avant la dérivation de clé ?
  }
  try {
    const { payload } = await jwtVerify(token, getLegacyPortalSecret(), { issuer: "portal" });
    if (typeof payload.iat !== "number" || payload.iat * 1000 >= LEGACY_PORTAL_TOKEN_ISSUED_BEFORE) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * Exige une session portail valide. Throw si absent.
 */
export async function requirePortalAuth(): Promise<PortalSession> {
  const session = await getPortalSession();
  if (!session) {
    throw new Error("Accès portail non autorisé");
  }
  return session;
}

/**
 * Supprime le cookie de session portail.
 */
export async function clearPortalSession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_NAME);
}
