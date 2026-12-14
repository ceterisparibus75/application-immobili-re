import { createClient } from "@supabase/supabase-js";
import * as nodePath from "path";
import { env } from "@/lib/env";

/**
 * Accès serveur aux fichiers d'une société dans Supabase Storage.
 *
 * Les actions qui reçoivent une URL ou un chemin de fichier du client ne
 * doivent JAMAIS faire de `fetch` sur cette URL (SSRF : le serveur irait
 * chercher n'importe quelle ressource interne ou externe) ni enregistrer un
 * chemin appartenant à une autre société. On ne retient donc qu'un chemin de
 * stockage, validé contre le préfixe de la société (mêmes conventions que
 * /api/storage/view), et le fichier est lu avec le client Supabase serveur.
 */

/** Dossiers racine dont le 2ᵉ segment est l'identifiant de la société. */
const SOCIETY_ID_FOLDERS = new Set([
  "documents",
  "logos",
  "invoices",
  "quittances",
  "leases",
  "diagnostics",
  "portal",
]);

/** Normalise un chemin brut ; null en cas de tentative de traversée. */
function sanitizeStoragePath(raw: string): string | null {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(decoded);
    decoded = decodeURIComponent(decoded);
  } catch {
    // Valeur brute conservée si le décodage échoue
  }
  decoded = decoded.replace(/\0/g, "").replace(/\\/g, "/");
  if (decoded.split("/").some((seg) => seg === "..")) return null;
  const resolved = nodePath.posix.normalize(decoded).replace(/^\/+/, "");
  if (!resolved || resolved === "." || resolved.startsWith("..") || resolved.includes("/../")) {
    return null;
  }
  return resolved;
}

/** Le chemin appartient-il au stockage de la société (`<dossier>/<societyId>/…`) ? */
export function isSocietyStoragePath(path: string, societyId: string): boolean {
  const clean = sanitizeStoragePath(path);
  if (!clean || clean !== path.replace(/^\/+/, "")) return false;
  const [root, owner, ...rest] = clean.split("/");
  return SOCIETY_ID_FOLDERS.has(root) && owner === societyId && rest.length > 0 && rest.every(Boolean);
}

function storageBucket(): string {
  return env.SUPABASE_STORAGE_BUCKET ?? "documents";
}

/**
 * Extrait un chemin de stockage de la société à partir de ce que fournit le
 * client : chemin brut, URL `/api/storage/view?path=…`, ou URL Supabase
 * Storage de NOTRE projet (signée, publique ou authentifiée) sur notre bucket.
 * Retourne null si la valeur ne désigne pas un fichier de la société.
 */
export function extractSocietyStoragePath(raw: string, societyId: string): string | null {
  const value = raw?.trim();
  if (!value) return null;

  let candidate: string | null = null;

  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//") || value.startsWith("/api/")) {
    let url: URL;
    try {
      url = new URL(value, "http://localhost");
    } catch {
      return null;
    }

    if (url.pathname === "/api/storage/view") {
      // Le paramètre `path` désigne l'objet ; l'hôte n'est jamais contacté.
      candidate = url.searchParams.get("path");
    } else {
      const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
      if (!supabaseUrl) return null;
      let supabaseOrigin: string;
      try {
        supabaseOrigin = new URL(supabaseUrl).origin;
      } catch {
        return null;
      }
      if (url.origin !== supabaseOrigin) return null;
      const match = url.pathname.match(
        /^\/storage\/v1\/object\/(?:(?:sign|public|authenticated|upload\/sign)\/)?([^/]+)\/(.+)$/
      );
      if (!match || match[1] !== storageBucket()) return null;
      candidate = match[2];
    }
  } else {
    candidate = value;
  }

  if (!candidate) return null;
  const clean = sanitizeStoragePath(candidate);
  if (!clean || !isSocietyStoragePath(clean, societyId)) return null;
  return clean;
}

/** URL interne (authentifiée et contrôlée) de consultation d'un fichier. */
export function storageViewUrl(path: string): string {
  return `/api/storage/view?path=${encodeURIComponent(path)}`;
}

/**
 * Télécharge un fichier de la société depuis Supabase Storage.
 * Le chemin DOIT avoir été validé par `extractSocietyStoragePath`.
 * Retourne null si le stockage n'est pas configuré ou si le fichier est absent.
 */
export async function downloadSocietyStorageFile(
  path: string,
  societyId: string
): Promise<{ buffer: Buffer; contentType: string | null } | null> {
  if (!isSocietyStoragePath(path, societyId)) return null;
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null;

  const supabase = createClient(supabaseUrl, supabaseKey);
  const { data, error } = await supabase.storage.from(storageBucket()).download(path);
  if (error || !data) return null;
  return {
    buffer: Buffer.from(await data.arrayBuffer()),
    contentType: data.type || null,
  };
}
