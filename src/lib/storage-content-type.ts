/**
 * Types affichables dans le navigateur. Tout le reste (HTML, XML, SVG, scripts,
 * bureautique…) est servi en téléchargement `application/octet-stream` : un
 * fichier déposé ne doit jamais s'exécuter dans l'origine de l'application.
 */
const INLINE_CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain; charset=utf-8",
};

export function resolveServedContent(
  fileName: string,
  forceDownload: boolean
): { contentType: string; attachment: boolean } {
  const ext = fileName.includes(".") ? (fileName.split(".").pop()?.toLowerCase() ?? "") : "";
  const inlineType = INLINE_CONTENT_TYPES[ext];
  if (!inlineType) {
    return { contentType: "application/octet-stream", attachment: true };
  }
  return { contentType: inlineType, attachment: forceDownload };
}
