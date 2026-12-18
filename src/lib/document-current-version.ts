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

export type DocumentAiFields = {
  aiSummary?: string | null;
  aiTags?: string[] | null;
  aiStatus?: string | null;
  aiRetryCount?: number | null;
};

export type CurrentDocumentAiReading = {
  /** Fichier affiché par l'aperçu (version « Actuel ») : cible de la lecture IA. */
  file: CurrentDocumentFile;
  aiSummary: string | null;
  aiTags: string[];
  aiStatus: string | null;
  aiRetryCount: number;
  /**
   * Lecture IA d'une version antérieure, quand la version affichée n'en a pas
   * (A547) : présentée comme telle, jamais comme celle du fichier affiché.
   */
  earlierReading: { versionNumber: number; fileName: string; aiSummary: string | null; aiTags: string[] } | null;
};

function hasReading(fields: DocumentAiFields): boolean {
  return Boolean(fields.aiSummary) || (fields.aiTags?.length ?? 0) > 0;
}

/**
 * Lecture IA du fichier « actuel » (A547, audit du 16/12/2026) : l'aperçu, le
 * résumé affiché et la relance de l'analyse portent sur la même version. Une
 * version est une ligne `Document` : sa lecture IA lui appartient.
 */
export function currentDocumentAiReading(
  doc: VersionedFile & DocumentAiFields & { versions?: Array<VersionedFile & DocumentAiFields> | null },
): CurrentDocumentAiReading {
  const file = currentDocumentFile(doc);
  const source: DocumentAiFields =
    file.id === doc.id ? doc : ((doc.versions ?? []).find((v) => v.id === file.id) ?? {});
  let earlierReading: CurrentDocumentAiReading["earlierReading"] = null;
  if (file.id !== doc.id && !hasReading(source)) {
    const earlier = [doc, ...(doc.versions ?? [])]
      .filter((v) => v.versionNumber < file.versionNumber && hasReading(v))
      .sort((x, y) => y.versionNumber - x.versionNumber)[0];
    if (earlier) {
      earlierReading = {
        versionNumber: earlier.versionNumber,
        fileName: earlier.fileName,
        aiSummary: earlier.aiSummary ?? null,
        aiTags: earlier.aiTags ?? [],
      };
    }
  }
  return {
    file,
    aiSummary: source.aiSummary ?? null,
    aiTags: source.aiTags ?? [],
    aiStatus: source.aiStatus ?? null,
    aiRetryCount: source.aiRetryCount ?? 0,
    earlierReading,
  };
}

export type LatestDocumentAiReading = {
  /** Ligne lue : le document d'origine ou l'une de ses versions. */
  id: string;
  versionNumber: number;
  fileName: string;
  aiSummary: string | null;
  aiTags: string[];
};

/**
 * Dernière version analysée (décision « Analyse automatique » du 16/12/2026) :
 * la lecture IA de plus haut numéro de version, document d'origine compris. La
 * recherche (liste de la GED, `/api/documents/search`) s'appuie sur elle ; la
 * fiche affiche la lecture de la version « Actuel », ou à défaut celle-ci
 * (`currentDocumentAiReading`). Null si aucune lecture.
 */
export function latestDocumentAiReading(
  doc: VersionedFile & DocumentAiFields & { versions?: Array<VersionedFile & DocumentAiFields> | null },
): LatestDocumentAiReading | null {
  const latest = [doc, ...(doc.versions ?? [])]
    .filter(hasReading)
    .sort((x, y) => y.versionNumber - x.versionNumber)[0];
  if (!latest) return null;
  return {
    id: latest.id,
    versionNumber: latest.versionNumber,
    fileName: latest.fileName,
    aiSummary: latest.aiSummary ?? null,
    aiTags: latest.aiTags ?? [],
  };
}
