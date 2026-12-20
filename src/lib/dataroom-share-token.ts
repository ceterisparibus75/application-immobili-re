import { createHash, randomBytes } from "node:crypto";

/**
 * Jeton du lien de partage public d'une dataroom (`/dataroom/share/<jeton>`).
 *
 * Revue de sécurité du 20/12/2026 : le jeton était un CUID (aléa non cryptographique)
 * stocké et recherché en clair. Désormais 256 bits de `randomBytes`, encodés en
 * base64url (43 caractères) ; la base ne garde que son empreinte SHA-256
 * (`Dataroom.shareToken`, préfixe `s1:`), comme les liens magiques du portail.
 * Un aléa de 256 bits rend une simple empreinte suffisante (pas de recherche par
 * essais). Le lien n'est donc affiché qu'à sa génération ; il se renouvelle
 * (l'ancien cesse de fonctionner).
 */
export const DATAROOM_SHARE_TOKEN_HASH_PREFIX = "s1:";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function hashDataroomShareToken(token: string): string {
  return `${DATAROOM_SHARE_TOKEN_HASH_PREFIX}${createHash("sha256").update(token).digest("hex")}`;
}

/** Nouveau jeton : `token` part dans le lien (jamais stocké), `hash` va en base. */
export function generateDataroomShareToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashDataroomShareToken(token) };
}

/**
 * Empreinte à chercher pour un jeton reçu d'une URL publique, ou `null` si le jeton
 * n'a pas la forme attendue (ancien CUID, empreinte rejouée, saisie quelconque) :
 * aucune requête n'est alors faite.
 */
export function dataroomShareTokenLookup(token: string | null | undefined): string | null {
  if (!token || !TOKEN_PATTERN.test(token)) return null;
  return hashDataroomShareToken(token);
}

/** Chemin public du lien de partage. */
export function dataroomSharePath(token: string): string {
  return `/dataroom/share/${token}`;
}
