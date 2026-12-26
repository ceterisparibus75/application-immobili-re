import { createHash } from "node:crypto";
import { extractSocietyStoragePath, protectedFileLink } from "./society-storage";

// L’empreinte porte sur l’objet stable, jamais sur une URL signée temporaire.
export function leaseFileReference(kind: "document" | "lease", id: string, societyId: string,
  path?: string | null, legacy?: string | null) {
  const href = protectedFileLink(kind, id, societyId, path, legacy);
  const object = extractSocietyStoragePath(path || legacy || "", societyId);
  if (!object || !href) return href;
  return href + "&version=" + createHash("sha256").update(object).digest("hex");
}
