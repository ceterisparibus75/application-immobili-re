import { isAllowedDocumentMimeType } from "./document-upload-security";

// Les File délivrés par un glisser-déposer n'ont pas de webkitRelativePath.
const paths = new WeakMap<File, string>();
export function relativeName(file: File) {
  return paths.get(file) || file.webkitRelativePath || file.name;
}

export type FolderSelection = { files: File[]; ignored: string[] };

export function selectLocalFiles(files: File[], pdfOnly: boolean): FolderSelection {
  const result: FolderSelection = { files: [], ignored: [] };
  for (const f of files) {
    const name = relativeName(f);
    if (!f.size || name.split("/").some(part => part.startsWith(".")) ||
      (pdfOnly ? f.type !== "application/pdf" || f.size > 20 * 1024 * 1024 : !isAllowedDocumentMimeType(f.type) || f.size > 100 * 1024 * 1024)) {
      result.ignored.push(name);
    } else result.files.push(f);
  }
  return result;
}

export async function collectDrop(transfer: DataTransfer, pdfOnly: boolean): Promise<FolderSelection> {
  const files: File[] = [];
  const unreadable: string[] = [];
  // Extraire toutes les entrées pendant l'évènement, avant le premier await.
  const entries: FileSystemEntry[] = [];
  const items = Array.from(transfer.items ?? []).filter(i => i.kind === "file");
  if (!items.length) return selectLocalFiles(Array.from(transfer.files), pdfOnly);
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    if (entry) entries.push(entry);
    else {
      const file = item.getAsFile();
      if (file) files.push(file);
      else unreadable.push("Dossier illisible, utilisez le sélecteur de dossier");
    }
  }
  async function visit(entry: FileSystemEntry, parent: string) {
    const path = parent + entry.name;
    if (entry.name.startsWith(".")) { unreadable.push(path); return; }
    try {
      if (entry.isFile) {
        const f = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail));
        paths.set(f, path);
        files.push(f);
      } else if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        // Chromium renvoie jusqu'à 100 entrées par lecture.
        while (true) {
          const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
          if (!batch.length) break;
          for (const child of batch) await visit(child, path + "/");
        }
      }
    } catch { unreadable.push(path); }
  }
  for (const entry of entries) await visit(entry, "");
  const result = selectLocalFiles(files, pdfOnly);
  return { files: result.files, ignored: result.ignored.concat(unreadable) };
}

// Transmission en mémoire vers la page d'ajout. Aucun envoi avant validation.
let transfer: { societyId: string; key: string; selection: FolderSelection } | null = null;
export function queueDrop(societyId: string, selection: FolderSelection) {
  const key = crypto.randomUUID();
  transfer = { societyId, key, selection };
  setTimeout(() => { if (transfer?.key === key) transfer = null; }, 120000);
  return key;
}
export function queuedDrop(societyId: string, key?: string) {
  return key && transfer?.key === key && transfer.societyId === societyId ? transfer.selection : null;
}
