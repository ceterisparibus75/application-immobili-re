import { expect, it } from "vitest";
import { collectDrop, relativeName, queueDrop, queuedDrop, selectLocalFiles } from "./folder-import";
import { encodeFolders, documentFolders } from "./document-folders";
import { sanitizeDocumentStorageFolder } from "./document-upload-security";

const pdf = (name: string) => new File(["a"], name, { type: "application/pdf" });
function folder(name: string, ...batches: unknown[][]) {
  return { name, isDirectory: true, createReader: () => ({
    readEntries: (ok: (items: unknown[]) => void) => ok(batches.shift() ?? []),
  }) };
}
it("parcourt toutes les pages du répertoire et distingue les homonymes", async () => {
  const entry = (name: string) => ({ name, isFile: true, file: (ok: (f: File) => void) => ok(pdf(name)) });
  const dir = folder("Été", Array.from({ length: 100 }, (_, i) => entry(i + ".pdf")),
    [folder("Août", [entry("0.pdf")]), entry(".privé"), { name: "erreur", isFile: true, file: () => { throw Error(); } }]);
  const result = await collectDrop({ items: [{ kind: "file", webkitGetAsEntry: () => dir }] } as unknown as DataTransfer, true);
  expect(result.files).toHaveLength(101);
  expect(relativeName(result.files[100])).toBe("Été/Août/0.pdf");
  expect(result.ignored).toEqual(["Été/.privé", "Été/erreur"]);
  const key = queueDrop("A", result);
  expect(queuedDrop("B", key)).toBeNull();
  expect(queuedDrop("A", key)).toBe(result);
});
it("filtre les formats selon le module", () => {
  const img = new File(["a"], "photo.png", { type: "image/png" });
  expect(selectLocalFiles([img], true).ignored).toEqual(["photo.png"]);
  expect(selectLocalFiles([img], false).files).toEqual([img]);
});
it("conserve les noms des dossiers après contrôle du stockage", () => {
  const path = encodeFolders("Été/Août + 2/0.pdf");
  expect(sanitizeDocumentStorageFolder(path)).toBe(path);
  for (const prefix of ["buildings/i", "general", "charges"]) {
    expect(documentFolders("documents/s/" + prefix + "/" + path + "/id.pdf", "s")).toEqual(["Été", "Août + 2"]);
  }
  expect(documentFolders("documents/s/general/ancien/id.pdf", "s")).toEqual(["ancien"]);
  expect(documentFolders("documents/s/general/ancien/id.pdf", "b")).toEqual([]);
  expect(() => encodeFolders("../a.pdf")).toThrow();
  expect(() => encodeFolders("a".repeat(220) + "/" + "b".repeat(220) + "/a.pdf")).toThrow();
});
