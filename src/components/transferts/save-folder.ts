import type { SharedFile } from "./collection";
import { validDirectory, validSegment } from "@/lib/transfer-details";

export async function saveFolder(
  files: SharedFile[],
  urlFor: (id: string) => Promise<string>,
  signal: AbortSignal,
) {
  const picker = window as Window & {
    showDirectoryPicker?: (opts: { mode: string }) => Promise<FileSystemDirectoryHandle>;
  };
  if (typeof picker.showDirectoryPicker !== "function")
    throw Error("Ce navigateur ne permet pas la sauvegarde par dossier. Téléchargez les fichiers séparément.");
  const parent = await picker.showDirectoryPicker({ mode: "readwrite" });
  const root = await parent.getDirectoryHandle("MyGestia-" + crypto.randomUUID(), { create: true });
  for (const file of files) {
    signal.throwIfAborted();
    if (!validSegment(file.name) || (file.directory && !validDirectory(file.directory)))
      throw Error("Nom non compatible.");
    let dir = root;
    for (const segment of file.directory?.split("/") ?? [])
      dir = await dir.getDirectoryHandle(segment, { create: true });
    const url = await urlFor(file.id);
    const res = await fetch(url, {
      signal,
      referrerPolicy: "no-referrer",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
    if (!res.ok || !res.body) throw Error("Fichier indisponible.");
    const handle = await dir.getFileHandle(file.name, { create: true });
    await res.body.pipeTo(await handle.createWritable(), { signal });
  }
}
