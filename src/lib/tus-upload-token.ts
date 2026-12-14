import { signValues, verifySignedValues } from "@/lib/signed-token";

/**
 * Jeton liant une URL d'upload TUS (créée avec la clé de service) à
 * l'utilisateur et à la société qui l'ont demandée. Sans lui, n'importe quel
 * utilisateur connecté pourrait écrire dans l'upload d'un autre client.
 *
 * Format : `<expiration en ms>.<HMAC-SHA256 hex>`.
 */
const TUS_TOKEN_PURPOSE = "tus-upload";
export const TUS_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

type TusTokenContext = { tusUrl: string; userId: string; societyId: string };

export function createTusUploadToken(context: TusTokenContext, now = Date.now()): string {
  const expiresAt = String(now + TUS_TOKEN_TTL_MS);
  const signature = signValues(TUS_TOKEN_PURPOSE, context.tusUrl, context.userId, context.societyId, expiresAt);
  return `${expiresAt}.${signature}`;
}

export function verifyTusUploadToken(
  token: string | null | undefined,
  context: TusTokenContext,
  now = Date.now()
): boolean {
  if (typeof token !== "string") return false;
  const match = /^(\d{1,16})\.([a-f0-9]{64})$/.exec(token);
  if (!match) return false;
  const [, expiresAt, signature] = match;
  if (Number(expiresAt) < now) return false;
  return verifySignedValues(signature, TUS_TOKEN_PURPOSE, context.tusUrl, context.userId, context.societyId, expiresAt);
}
