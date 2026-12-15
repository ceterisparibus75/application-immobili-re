/**
 * Fichier « actuel » d'un document versionné (A176, 17/12/2026).
 *
 * Un document parent garde son fichier d'origine ; chaque nouvelle version est une
 * ligne `Document` rattachée (`versionOf`). La liste des versions marque « Actuel » la
 * version de plus haut numéro : l'aperçu et le téléchargement principaux doivent ouvrir
 * ce même fichier, jamais l'original. Les versions anciennes restent accessibles dans
 * l'onglet « Versions ».
 */

export type VersionedFile = {
  id: string;
  fileName: string;
  fileUrl: string;
  storagePath: string | null;
  versionNumber: number;
  mimeType?: string | null;
};

export type CurrentDocumentFile = {
  id: string;
  fileName: string;
  fileUrl: string;
  storagePath: string | null;
  versionNumber: number;
  mimeType: string | null;
};

/** Version de plus haut numéro (le parent à égalité), type MIME du parent à défaut. */
export function currentDocumentFile(
  doc: VersionedFile & { versions?: VersionedFile[] | null },
): CurrentDocumentFile {
  let current: VersionedFile = doc;
  for (const version of doc.versions ?? []) {
    if (version.versionNumber > current.versionNumber) current = version;
  }
  return {
    id: current.id,
    fileName: current.fileName,
    fileUrl: current.fileUrl,
    storagePath: current.storagePath,
    versionNumber: current.versionNumber,
    mimeType: current.mimeType ?? doc.mimeType ?? null,
  };
}

/** Adresse de consultation (ou de téléchargement avec `download`) d'un fichier. */
export function documentFileHref(
  file: { storagePath: string | null; fileUrl: string },
  options: { download?: boolean } = {},
): string {
  if (!file.storagePath) return file.fileUrl;
  return `/api/storage/view?path=${encodeURIComponent(file.storagePath)}${options.download ? "&dl=1" : ""}`;
}
