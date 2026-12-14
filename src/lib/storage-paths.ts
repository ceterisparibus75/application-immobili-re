/**
 * Contrôle des chemins de stockage fournis par le client.
 *
 * Les routes qui téléchargent un fichier avec la clé « service role » (qui
 * contourne toute règle d'accès Supabase) ne doivent jamais faire confiance à
 * un `storagePath` arbitraire : seuls les chemins temporaires de l'appelant
 * (ou un dossier précis de sa société) sont acceptés.
 */

type StoragePathContext = { societyId: string; userId: string };

/** Refuse les chemins vides, absolus, avec traversée, octet nul ou barre oblique inverse. */
export function isSafeStoragePath(storagePath: unknown): storagePath is string {
  if (typeof storagePath !== "string" || storagePath.length === 0 || storagePath.length > 512) {
    return false;
  }
  if (storagePath.startsWith("/") || storagePath.includes("\\") || storagePath.includes("\0")) {
    return false;
  }
  return storagePath.split("/").every((segment) => segment !== ".." && segment !== "." && segment !== "");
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
