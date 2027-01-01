import { Buffer } from "node:buffer";

// Contrôle de forme uniquement. Supabase vérifie la signature et les droits.
// Ne jamais transmettre une clé opaque à un décodeur JWT.
export function storageServiceHeaders(key: string | undefined): Record<string, string> | null {
  if (!key || /\s/.test(key)) return null;
  if (/^sb_secret_[A-Za-z0-9_-]{31}$/.test(key)) return { apikey: key };

  // Les anciennes clés de service Supabase sont des JWT HS256.
  if (key.length < 100 || !/^[\w-]+\.[\w-]+\.[\w-]{43}$/.test(key)) return null;
  const [header, payload] = key.split(".");
  try {
    const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    if (decode(header)?.alg !== "HS256" || decode(payload)?.role !== "service_role") return null;
  } catch {
    return null;
  }
  return { apikey: key, Authorization: `Bearer ${key}` };
}
