import { hasAllowedDocumentExtension } from "@/lib/document-upload-security";
import { hasCollision, relativeName, validDirectory, validSegment } from "@/lib/transfer-details";
import type { getTransferUpload } from "@/actions/transfers";

export type Grant = Awaited<ReturnType<typeof getTransferUpload>>;

export const accept = ".png,.jpg,.jpeg,.pdf,.webp,.doc,.docx";

export function addresses(raw: string) {
  return [
    ...new Set(
      raw
        .toLowerCase()
        .split(/[\s,;]+/)
        .filter(Boolean),
    ),
  ];
}

export function fileInput(file: File) {
  const directory = file.webkitRelativePath?.split("/").slice(0, -1).join("/");
  return { name: file.name, size: file.size, mime: file.type, ...(directory ? { directory } : {}) };
}

export function selectionIssue(
  files: File[],
  docs: { name: string; size?: number | null }[],
  maxBytes: number,
) {
  if (files.length + docs.length > 50) return "Sélectionnez 50 fichiers au maximum.";
  if ([...docs, ...files].some((f) => (f.size ?? 0) > 2_000_000_000))
    return "Chaque fichier doit peser au maximum 2 Go.";
  if (hasCollision([...docs, ...files.map(fileInput)]))
    return "Deux fichiers portent le même nom. Retirez ou renommez le doublon.";
  for (const f of files) {
    const { directory } = fileInput(f);
    if (!f.size || !validSegment(f.name) || (directory && !validDirectory(directory)))
      return "Vérifiez la taille et le nom du fichier " + f.name + ".";
    if (!hasAllowedDocumentExtension(f.name, f.type)) return "Format non pris en charge pour " + f.name + ".";
  }
  if (files.reduce((n, f) => n + f.size, 0) > maxBytes)
    return "Le volume des fichiers dépasse le plafond du transfert.";
  return "";
}

export async function uploadFile(
  file: File,
  grant: Grant,
  signal: AbortSignal,
  progress: (bytes: number) => void,
) {
  const { Upload } = await import("tus-js-client");
  signal.throwIfAborted();
  const endpoint = new URL(grant.endpoint);
  const metadata = { bucketName: grant.bucket, objectName: grant.path, contentType: file.type };
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const finished = new Promise<void>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const upload = new Upload(file, {
    endpoint: grant.endpoint,
    chunkSize: 6 * 1024 * 1024,
    retryDelays: [0, 2000, 5000, 10000, 20000],
    headers: { "x-signature": grant.token },
    metadata,
    removeFingerprintOnSuccess: true,
    fingerprint: async () =>
      ["mygestia-transfer", endpoint.origin, grant.bucket, grant.path, file.lastModified, file.size].join(
        "|",
      ),
    onBeforeRequest: (req) => {
      if (new URL(req.getURL()).origin !== endpoint.origin) throw Error("Destination du dépôt invalide");
    },
    onProgress: progress,
    onSuccess: () => resolve(),
    onError: () => reject(Error("Dépôt interrompu")),
  });
  const previous = (await upload.findPreviousUploads()).find((u) => {
    if (
      !u.uploadUrl ||
      u.size !== file.size ||
      u.metadata?.objectName !== grant.path ||
      u.metadata?.bucketName !== grant.bucket
    )
      return false;
    try {
      return new URL(u.uploadUrl).origin === endpoint.origin;
    } catch {
      return false;
    }
  });
  signal.throwIfAborted();
  if (previous) upload.resumeFromPreviousUpload(previous);
  const pause = () => {
    void upload.abort().catch(() => {});
    reject(Error("Dépôt suspendu"));
  };
  signal.addEventListener("abort", pause, { once: true });
  try {
    upload.start();
    await finished;
  } finally {
    signal.removeEventListener("abort", pause);
  }
}

// Seuls les chemins complets non ambigus sont candidats. Ne jamais associer deux
// homonymes par leur seul nom, même s’ils ont la même taille et le même type.
export function matchResumeFiles(
  expected: { id: string; name: string; directory: string | null; size: number; mime: string }[],
  files: FileList,
) {
  const sources = new Map<string, File | null>();
  const wanted = new Set(expected.map((f) => relativeName(f)));
  for (const file of Array.from(files)) {
    const path = relativeName(fileInput(file));
    if (wanted.has(path)) sources.set(path, sources.has(path) ? null : file);
  }
  return expected.flatMap((f) => {
    const file = sources.get(relativeName(f));
    return file && file.size === f.size && file.type === f.mime ? [{ id: f.id, file }] : [];
  });
}
