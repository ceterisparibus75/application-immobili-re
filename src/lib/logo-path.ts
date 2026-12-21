/** Même format que signed-upload. Aucun décodage ni normalisation avant validation. */
export function resolveLogoStoragePath(path: unknown, societyId: string): string | null {
  if (typeof path !== "string" || path.length > 1024 || !societyId) return null;
  const match = /^logos\/([A-Za-z0-9_-]+)\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:png|jpe?g|webp)$/i.exec(path);
  return match && match[1] === societyId && path.startsWith("logos/") && match[0] === path ? path : null;
}
