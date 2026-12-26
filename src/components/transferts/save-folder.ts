import type { SharedFile } from "./collection";
import { hasCollision, validDirectory, validSegment } from "@/lib/transfer-details";

export type FolderProgress = { root: FileSystemDirectoryHandle; completed: number };

export function downloadUrl(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))
  )
    throw Error("Adresse de téléchargement invalide.");
  return url.href;
}

export async function saveFolder(
  files: SharedFile[],
  urlFor: (id: string) => Promise<string>,
  signal: AbortSignal,
  previous: FolderProgress | undefined,
  onProgress: (progress: FolderProgress) => void,
) {
  signal.throwIfAborted();
  if (
    hasCollision(files) ||
    files.some((f) => !validSegment(f.name) || (f.directory && !validDirectory(f.directory)))
  )
    throw Error("Noms de fichiers incompatibles.");
  let root = previous?.root;
  if (!root) {
    const picker = window as Window & {
      showDirectoryPicker?: (opts: { mode: string }) => Promise<FileSystemDirectoryHandle>;
    };
    if (typeof picker.showDirectoryPicker !== "function")
      throw Error("Ce navigateur ne permet pas la sauvegarde par dossier.");
    const parent = await picker.showDirectoryPicker({ mode: "readwrite" });
    signal.throwIfAborted();
    root = await parent.getDirectoryHandle("MyGestia-" + crypto.randomUUID(), { create: true });
    signal.throwIfAborted();
    onProgress({ root, completed: 0 });
  }
  for (let index = previous?.completed ?? 0; index < files.length; index++) {
    signal.throwIfAborted();
    const file = files[index];
    let dir = root;
    for (const segment of file.directory?.split("/") ?? []) {
      signal.throwIfAborted();
      dir = await dir.getDirectoryHandle(segment, { create: true });
    }
    signal.throwIfAborted();
    const url = downloadUrl(await urlFor(file.id));
    signal.throwIfAborted();
    const res = await fetch(url, {
      signal,
      referrerPolicy: "no-referrer",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
    if (!res.ok || !res.body) throw Error("Fichier indisponible.");
    let received = 0;
    const checkSize = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > file.size) throw Error("Fichier trop volumineux.");
        controller.enqueue(chunk);
      },
      flush() {
        if (received !== file.size) throw Error("Fichier incomplet.");
      },
    });
    try {
      signal.throwIfAborted();
      const handle = await dir.getFileHandle(file.name, { create: true });
      if ((await handle.getFile()).size !== 0) throw Error("Fichier existant.");
      signal.throwIfAborted();
      const writer = await handle.createWritable();
      await res.body.pipeThrough(checkSize).pipeTo(writer, { signal });
    } catch (error) {
      if (!res.body.locked) await res.body.cancel().catch(() => {});
      throw error;
    }
    onProgress({ root, completed: index + 1 });
  }
}
