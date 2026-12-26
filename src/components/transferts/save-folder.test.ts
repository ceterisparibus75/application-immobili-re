/// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { saveFolder, type FolderProgress } from "./save-folder";

const files = [
  { id: "1", name: "Plan.pdf", directory: "Maison", size: 3 },
  { id: "2", name: "Plan.pdf", directory: "Terrain", size: 3 },
];
function destination() {
  const close = vi.fn(),
    abort = vi.fn();
  const getFile = vi.fn(async () => ({ size: 0 }));
  const createWritable = vi.fn(async () => new WritableStream({ close, abort }));
  const root = {
    getFileHandle: vi.fn(async () => ({ getFile, createWritable })),
    getDirectoryHandle: vi.fn(async (): Promise<unknown> => root),
  };
  const showDirectoryPicker = vi.fn(async () => root);
  vi.stubGlobal("window", { showDirectoryPicker });
  return { close, abort, getFile, createWritable, showDirectoryPicker, root };
}
afterEach(() => vi.unstubAllGlobals());

it("reprend au premier fichier non terminé et redemande son lien", async () => {
  const { close, showDirectoryPicker, root } = destination();
  const links = vi.fn(async (id: string) => "https://example.invalid/" + id);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("abc")),
  );
  const first = new AbortController();
  let step: FolderProgress | undefined;
  await expect(
    saveFolder(files, links, first.signal, undefined, (value) => {
      step = value;
      if (value.completed === 1) first.abort();
    }),
  ).rejects.toThrow();
  expect(close).toHaveBeenCalledTimes(1);
  expect(step).toMatchObject({ completed: 1 });
  await saveFolder(files, links, new AbortController().signal, step, (value) => {
    step = value;
  });
  expect(close).toHaveBeenCalledTimes(2);
  expect(links.mock.calls).toEqual([["1"], ["2"]]);
  expect(showDirectoryPicker).toHaveBeenCalledOnce();
  expect(root.getDirectoryHandle.mock.calls.length).toBe(3);
  expect(step).toMatchObject({ completed: 2 });
});

it.each(["ab", "abcd"])("ne valide pas un flux de taille incorrecte (%s)", async (value) => {
  const { close, abort } = destination();
  const onProgress = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(value)),
  );
  await expect(
    saveFolder(
      files,
      async () => "https://example.invalid/doc",
      new AbortController().signal,
      undefined,
      onProgress,
    ),
  ).rejects.toThrow();
  expect(close).not.toHaveBeenCalled();
  expect(abort).toHaveBeenCalledOnce();
  expect(onProgress).toHaveBeenCalledTimes(1);
  expect(onProgress.mock.calls[0][0].completed).toBe(0);
});

it("conserve un fichier non vide ajouté dans le dossier avant la reprise", async () => {
  const { getFile, createWritable } = destination();
  getFile.mockResolvedValue({ size: 1 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("abc")),
  );
  await expect(
    saveFolder(
      files,
      async () => "https://example.invalid/doc",
      new AbortController().signal,
      undefined,
      vi.fn(),
    ),
  ).rejects.toThrow(/existant/);
  expect(createWritable).not.toHaveBeenCalled();
});
