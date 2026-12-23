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

const COOKIE_NAME = "portal-token";
const TOKEN_EXPIRY = "24h";

interface PortalSession {
  societyId: string;
  tenantId: string;
  email: string;
}

/**
 * Crée un JWT pour une session portail locataire et le stocke en cookie.
 */
export async function createPortalSession(tenantId: string, email: string, societyId: string): Promise<void> {
  if (!societyId?.trim()) throw new Error("Société du portail requise");
  const token = await new SignJWT({ tenantId, societyId, email: email.toLowerCase() })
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

    if (typeof payload.societyId !== "string" || !payload.societyId.trim()) return null;
    return { tenantId: payload.tenantId, societyId: payload.societyId, email: payload.email };
  } catch {
    return null;
  }
}

/**
 * Vérifie un jeton portail, signé par la clé dérivée uniquement. La tolérance des
 * jetons signés avec AUTH_SECRET brut (transition du 14/12/2026, sessions de 24 h)
 * est retirée le 20/12/2026 : plus aucune session ancienne n'est valable.
 */
export async function verifyPortalToken(token: string): Promise<Record<string, unknown> | null> {
  try {
    const { payload } = await jwtVerify(token, getPortalSigningKey(), { issuer: "portal" });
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
