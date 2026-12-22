// UTF-8 en base64url : préserve accents, espaces et noms homonymes sans
// transmettre de chemin libre au stockage. La racine de l'import est incluse.
export function encodeFolders(relativePath: string): string {
  const parts = relativePath.split("/").slice(0, -1);
  if (!parts.length) return "";
  const encoded = parts.map(p => {
    if (!p || p === "." || p === ".." || p.length > 255) throw Error("Nom de dossier invalide");
    return btoa(String.fromCharCode(...new TextEncoder().encode(p))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  });
  const result = "ged-v1/" + encoded.join("/");
  if (result.length > 390) throw Error("Chemin trop long. Importez un sous-dossier.");
  return result;
}

export function documentFolders(storagePath: string | null, societyId: string): string[] {
  const root = `documents/${societyId}/`;
  if (!storagePath?.startsWith(root)) return [];
  const parts = storagePath.slice(root.length).split("/").slice(0, -1);
  const scope = parts.shift();
  if (["buildings", "leases", "tenants", "lots"].includes(scope ?? "")) parts.shift();
  else if (scope !== "charges" && scope !== "general") return [];
  if (parts[0] !== "ged-v1") return parts;
  try {
    return parts.slice(1).map(p => {
      const raw = atob(p.replaceAll("-", "+").replaceAll("_", "/"));
      return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
    });
  } catch { return parts; }
}
