import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Jetons à usage unique stockés dans `User.resetToken` (revue de sécurité du 20/12/2026) :
 * lien de réinitialisation du mot de passe (1 h), lien d'invitation (72 h) et code de
 * confirmation d'inscription (6 chiffres, 30 min). La base ne garde que leur empreinte
 * HMAC-SHA256 (clé AUTH_SECRET) : une lecture de la table ne suffit plus à prendre un
 * compte. Une simple empreinte SHA-256 se retrouverait par essais pour un code de
 * 6 chiffres ; l'HMAC exige en plus le secret de l'application.
 *
 * Usages séparés dans l'empreinte (relecture du 20/12/2026) : un lien (réinitialisation,
 * invitation : 64 caractères hexadécimaux) est empreinté sous la portée `link`, un code
 * d'inscription sous la portée `signup:<adresse>`. Un code d'inscription ne peut donc pas
 * servir de lien de réinitialisation, et deux inscriptions qui tirent le même code
 * n'entrent plus en collision sur l'index unique `User_resetToken_key`.
 *
 * Période de transition close le 20/12/2026 (décision de l'utilisateur, le jour du
 * déploiement) : les valeurs écrites en clair avant le correctif ne sont plus acceptées.
 * Liens d'invitation et codes d'inscription envoyés avant : à renvoyer.
 */
export const RESET_TOKEN_HASH_PREFIX = "h1:";
export const LEGACY_PLAIN_RESET_TOKENS_ACCEPTED = false;

function resetTokenSecret(): string {
  // Même lecture que src/lib/auth-jwt.ts : `env` refuse un secret de test court.
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET manquant");
  return secret;
}

/** Portée d'un lien de réinitialisation ou d'invitation. */
export const RESET_LINK_SCOPE = "link";

/** Portée d'un code d'inscription : liée à l'adresse (minuscules, sans espaces). */
export function signupCodeScope(email: string): string {
  return `signup:${email.trim().toLowerCase()}`;
}

/** Forme d'un lien de réinitialisation ou d'invitation (`randomBytes(32).toString("hex")`). */
export function isResetLinkTokenFormat(token: string): boolean {
  return /^[0-9a-f]{64}$/.test(token);
}

/** Empreinte à stocker dans `User.resetToken` (jamais la valeur envoyée au destinataire). */
export function hashResetToken(token: string, scope: string): string {
  const digest = createHmac("sha256", resetTokenSecret()).update(`${scope}\n${token}`).digest("hex");
  return `${RESET_TOKEN_HASH_PREFIX}${digest}`;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Le jeton reçu correspond-il à la valeur stockée ? Une valeur reçue qui ressemble déjà à
 * une empreinte est refusée : quelqu'un qui a lu la table ne peut pas la rejouer.
 */
export function resetTokenMatches(stored: string | null | undefined, received: string, scope: string): boolean {
  if (!stored || !received || received.startsWith(RESET_TOKEN_HASH_PREFIX)) return false;
  if (stored.startsWith(RESET_TOKEN_HASH_PREFIX)) return safeEqual(stored, hashResetToken(received, scope));
  return LEGACY_PLAIN_RESET_TOKENS_ACCEPTED && safeEqual(stored, received);
}

/**
 * Valeurs à chercher en base pour un jeton reçu (recherche par `resetToken`, colonne
 * unique) : l'empreinte, et pendant la transition la valeur en clair.
 */
export function resetTokenLookupValues(received: string, scope: string): string[] {
  if (!received || received.startsWith(RESET_TOKEN_HASH_PREFIX)) return [];
  const values = [hashResetToken(received, scope)];
  if (LEGACY_PLAIN_RESET_TOKENS_ACCEPTED) values.push(received);
  return values;
}
