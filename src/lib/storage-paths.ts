/**
 * Contrôle des chemins de stockage fournis par le client.
 *
 * Les routes qui téléchargent un fichier avec la clé « service role » (qui
 * contourne toute règle d'accès Supabase) ne doivent jamais faire confiance à
 * un `storagePath` arbitraire : seuls les chemins temporaires de l'appelant
 * (ou un dossier précis de sa société) sont acceptés.
 */

type StoragePathContext = { societyId: string; userId: string };

/**
 * Caractères interdits dans un chemin de stockage : `%` (storage-js insère le chemin
 * tel quel dans l'URL, et `%2e%2e` y serait résolu en `..`), antislash (traité comme
 * `/` par l'analyseur d'URL), `?` et `#` (couperaient le chemin), caractères de contrôle.
 */
const FORBIDDEN_STORAGE_PATH_CHARS = /[%\\?#\u0000-\u001f\u007f]/;

/**
 * Refuse les chemins vides, absolus, avec traversée (`.`, `..`, segment vide),
 * encodage `%`, antislash, `?`, `#` ou caractère de contrôle.
 */
export function isSafeStoragePath(storagePath: unknown): storagePath is string {
  if (typeof storagePath !== "string" || storagePath.length === 0 || storagePath.length > 512) {
    return false;
  }
  if (storagePath.startsWith("/") || FORBIDDEN_STORAGE_PATH_CHARS.test(storagePath)) {
    return false;
  }
  return storagePath.split("/").every((segment) => segment !== ".." && segment !== "." && segment !== "");
}

/**
 * Normalise le chemin demandé à /api/storage/view (paramètre `path`, déjà décodé une
 * fois par l'analyse de l'URL) : décode les encodages supplémentaires éventuels
 * (liens doublement encodés), au plus 3 fois, puis refuse tout ce qui n'est pas un
 * chemin sûr — en particulier tout `%` restant. Le chemin renvoyé est exactement
 * celui à contrôler (propriété) ET à transmettre au stockage.
 */
export function normalizeRequestedStoragePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let current = raw.trim();
  for (let i = 0; i < 3 && current.includes("%"); i++) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (decoded === current) break;
    current = decoded;
  }
  return isSafeStoragePath(current) ? current : null;
}

/**
 * Chemin temporaire appartenant à l'appelant : `temp/<userId>/…` (signed-upload
 * sans société) ou `temp/<societyId>/import/…` (import de baux de la société active).
 */
export function isAllowedTemporaryPath(storagePath: unknown, context: StoragePathContext): storagePath is string {
  if (!isSafeStoragePath(storagePath)) return false;
  return (
    storagePath.startsWith(`temp/${context.societyId}/import/`) ||
    storagePath.startsWith(`temp/${context.userId}/`)
  );
}

/** Chemin d'un document de la société active, dans un dossier donné (ex. « emprunts »). */
export function isSocietyDocumentPath(
  storagePath: unknown,
  societyId: string,
  folder: string
): storagePath is string {
  if (!isSafeStoragePath(storagePath)) return false;
  return storagePath.startsWith(`documents/${societyId}/${folder}/`);
}
