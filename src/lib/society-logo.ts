import { resolveLogoStoragePath } from "@/lib/logo-path";
export { resolveLogoStoragePath };
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

const DEFAULT_BUCKET = "documents";

/**
 * Télécharge le logo et le renvoie en data URL (PNG/JPEG), ou null si absent,
 * Storage non configuré ou erreur (jamais bloquant pour le PDF).
 */
export async function loadSocietyLogoDataUrl(logoUrl: string | null | undefined, societyId: string): Promise<string | null> {
  if (!logoUrl) return null;
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const storagePath = resolveLogoStoragePath(logoUrl, societyId);
  if (!storagePath) return null;
  try {
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? DEFAULT_BUCKET;
    const { data: blob, error } = await createClient(url, key).storage.from(bucket).download(storagePath);
    if (error || !blob) {
      if (error) console.error("[society-logo] Téléchargement du logo échoué:", error.message, "| path:", storagePath);
      return null;
    }
    const b64 = Buffer.from(await blob.arrayBuffer()).toString("base64");
    const mime = /\.png$/i.test(storagePath) ? "image/png" : /\.webp$/i.test(storagePath) ? "image/webp" : "image/jpeg";
    return `data:${mime};base64,${b64}`;
  } catch (error) {
    console.error("[society-logo] Exception logo:", error);
    return null;
  }
}
