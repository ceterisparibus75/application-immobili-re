import { createHash, randomBytes, timingSafeEqual } from "crypto";

/**
 * Clés de l'API publique v1.
 *
 * Format : `mgk_<8 caractères hexadécimaux>_<43 caractères base64url>`.
 * - la partie `mgk_<hex>` est le PRÉFIXE visible, unique, stocké en clair : il
 *   sert à retrouver la clé en base et à l'identifier à l'écran ;
 * - la clé complète n'est JAMAIS stockée : seule son empreinte SHA-256 l'est.
 *   La partie secrète porte 256 bits d'aléa : une empreinte sans sel suffit
 *   (aucune attaque par dictionnaire possible), et permet une vérification
 *   rapide à chaque requête.
 */
export const API_KEY_PREFIX_TAG = "mgk_";
const API_KEY_PATTERN = /^mgk_([0-9a-f]{8})_([A-Za-z0-9_-]{43})$/;

export type GeneratedApiKey = {
  /** Clé complète : à afficher UNE seule fois, jamais stockée. */
  key: string;
  /** Préfixe visible (ex. « mgk_3f9a1c2b »). */
  prefix: string;
  /** Empreinte SHA-256 (hexadécimal) de la clé complète. */
  keyHash: string;
};

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function generateApiKey(): GeneratedApiKey {
  const prefix = `${API_KEY_PREFIX_TAG}${randomBytes(4).toString("hex")}`;
  const secret = randomBytes(32).toString("base64url");
  const key = `${prefix}_${secret}`;
  return { key, prefix, keyHash: hashApiKey(key) };
}

/** Préfixe d'une clé bien formée, sinon null (aucune requête en base dans ce cas). */
export function parseApiKeyPrefix(key: string): string | null {
  const match = API_KEY_PATTERN.exec(key);
  return match ? `${API_KEY_PREFIX_TAG}${match[1]}` : null;
}

/**
 * Compare en temps constant l'empreinte de la clé présentée à l'empreinte
 * stockée (deux chaînes hexadécimales de 64 caractères).
 */
export function apiKeyMatchesHash(key: string, storedHash: string): boolean {
  const presented = Buffer.from(hashApiKey(key), "hex");
  const stored = Buffer.from(storedHash, "hex");
  if (presented.length !== 32 || stored.length !== 32) return false;
  return timingSafeEqual(presented, stored);
}

/** Lit la clé dans l'en-tête `Authorization: Bearer <clé>` (seule méthode acceptée). */
export function readBearerKey(authorization: string | null): string | null {
  if (!authorization) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization);
  return match ? match[1] : null;
}
