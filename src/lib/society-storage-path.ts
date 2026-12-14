import * as nodePath from "path";

/**
 * Vérifie qu'un chemin de stockage reçu du client désigne bien un objet rangé
 * sous `<dossierRacine>/<societyId>/…` (convention de /api/storage/view) et ne
 * contient aucune astuce de contournement (« .. », encodage %, octet nul,
 * antislash, chemin absolu, segments vides).
 */
export function isSocietyStoragePath(
  path: unknown,
  rootFolder: string,
  societyId: string
): path is string {
  if (typeof path !== "string" || path.length === 0 || path.length > 1024) return false;
  if (!societyId || !rootFolder) return false;
  if (/[\0\\%]/.test(path)) return false;
  if (path.startsWith("/")) return false;
  if (nodePath.posix.normalize(path) !== path) return false;
  if (path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return false;
  }
  const prefix = `${rootFolder}/${societyId}/`;
  return path.startsWith(prefix) && path.length > prefix.length;
}

/** URL interne de consultation d'un objet du stockage (contrôle d'accès par /api/storage/view). */
export function storageViewUrl(path: string): string {
  return `/api/storage/view?path=${encodeURIComponent(path)}`;
}
