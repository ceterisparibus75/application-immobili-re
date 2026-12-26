import { createHash } from "node:crypto";
import { extractSocietyStoragePath, protectedFileLink } from "./society-storage";

export function leaseFileVersion(object: string) {
  return createHash("sha256").update(object).digest("hex");
}

// L’empreinte porte sur l’objet stable, jamais sur une URL signée temporaire.
export function leaseFileReference(kind: "document" | "lease", id: string, societyId: string,
  path?: string | null, legacy?: string | null) {
  const href = protectedFileLink(kind, id, societyId, path, legacy);
  const object = extractSocietyStoragePath(path || legacy || "", societyId);
  if (!object || !href) return href;
  return href + "&version=" + leaseFileVersion(object);
}
