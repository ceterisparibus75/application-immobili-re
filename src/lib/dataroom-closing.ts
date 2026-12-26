export function closingPath(index: number, name: string) {
  const clean = name
    .normalize("NFC")
    .replace(/[^a-zA-Z0-9À-ÿ ._-]/g, "_")
    .replace(/\.{2,}/g, "_")
    .trim()
    .slice(0, 164);
  return "Documents/" + String(index + 1).padStart(4, "0") + "-" + (clean || "piece");
}
export function transferable(rights: { masks: unknown[]; download: boolean }, mark: boolean) {
  return rights.download && !rights.masks.length && !mark;
}
export function closingTitle(scope: string) {
  return scope === "owner" ? "Propriétaire · strictement interne" : scope === "notary" ? "Notaire" : "Acquéreur";
}
