// Logo de société pour les PDF générés côté serveur — pas de "use server".
//
// Même résolution que la facture PDF (src/app/api/invoices/[id]/pdf/route.ts) :
// `Society.logoUrl` est un chemin Storage (ou une URL Supabase signée /
// publique dont on extrait le chemin), téléchargé avec la clé de service puis
// embarqué en data URL base64 (aucune URL temporaire dans le PDF).

import * as nodePath from "path";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

const DEFAULT_BUCKET = "documents";

/** Chemin Storage du logo, assaini (null si traversée ou URL non reconnue). */
export function resolveLogoStoragePath(logoUrl: string): string | null {
  let decoded = logoUrl;
  try {
    decoded = decodeURIComponent(decodeURIComponent(decoded));
  } catch {
    /* chemin non encodé */
  }
  const normalized = nodePath.posix.normalize(decoded.replace(/\0/g, "")).replace(/^\/+/, "");
  if (normalized.startsWith("..")) return null;
  if (!normalized.startsWith("http")) return normalized || null;
  const m = normalized.match(/\/storage\/v1\/object\/(?:upload\/sign\/|sign\/|public\/)[^/]+\/(.+?)(?:\?|$)/);
  return m ? m[1] : null;
}

/**
 * Télécharge le logo et le renvoie en data URL (PNG/JPEG), ou null si absent,
 * Storage non configuré ou erreur (jamais bloquant pour le PDF).
 */
export async function loadSocietyLogoDataUrl(logoUrl: string | null | undefined): Promise<string | null> {
  if (!logoUrl) return null;
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const storagePath = resolveLogoStoragePath(logoUrl);
  if (!storagePath) return null;
  try {
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? DEFAULT_BUCKET;
    const { data: blob, error } = await createClient(url, key).storage.from(bucket).download(storagePath);
    if (error || !blob) {
      if (error) console.error("[society-logo] Téléchargement du logo échoué:", error.message, "| path:", storagePath);
      return null;
    }
    const b64 = Buffer.from(await blob.arrayBuffer()).toString("base64");
    const mime = /\.png$/i.test(storagePath) ? "image/png" : "image/jpeg";
    return `data:${mime};base64,${b64}`;
  } catch (error) {
    console.error("[society-logo] Exception logo:", error);
    return null;
  }
}
