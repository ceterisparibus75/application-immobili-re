import { beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { prismaMock as db } from "@/test/mocks/prisma";
import { archiveReceived, receivedUrl } from "./transfer-received";

const m = vi.hoisted(() => ({
  download: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  revision: vi.fn(),
  url: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: { SUPABASE_STORAGE_BUCKET: "documents" } }));
vi.mock("./transfer", () => ({
  TRANSFER_BUCKET: "private",
  transferRevision: m.revision,
  transferStorage: () => ({
    storage: {
      from: (bucket: string) =>
        bucket === "private"
          ? { download: m.download, createSignedUrl: m.url }
          : { upload: m.upload, remove: m.remove },
    },
  }),
}));
const bytes = Buffer.from("%PDF-1.6");
const file = {
  id: "f",
  transferId: "t",
  name: "DPE.pdf",
  path: "s/t/6cca794a-4dda-476d-9477-69ee36b7c197",
  size: BigInt(bytes.length),
  status: "CLEAN",
  mime: "application/pdf",
  storageRevision: "v1",
  digest: createHash("sha256").update(bytes).digest("hex"),
};
function setup(changes: object = {}) {
  db.transfer.findFirstOrThrow.mockResolvedValue({
    id: "t",
    societyId: "s",
    collection: true,
    expiresAt: new Date(Date.now() + 1e6),
    files: [{ ...file, ...changes }],
  } as never);
}
const archive = () => archiveReceived("s", "u", "t", "f", "diagnostic");
beforeEach(() => {
  vi.clearAllMocks();
  setup();
  m.revision.mockResolvedValue("v1");
  m.download.mockResolvedValue({ data: { size: bytes.length, arrayBuffer: async () => bytes } });
  m.upload.mockResolvedValue({ error: null });
  db.transferFile.updateMany.mockResolvedValue({ count: 1 });
});
it.each([
  { status: "PENDING" },
  { status: "REJECTED" },
  { digest: null },
  { storageRevision: "v0" },
  { path: "autre/t/a" },
  { name: "RIB.pdf" },
])("bloque les lectures interdites %#", async (changes) => {
  setup(changes);
  await expect(archive()).rejects.toThrow();
  await expect(receivedUrl("s", "t", "f")).rejects.toThrow();
  expect(m.url).not.toHaveBeenCalled();
  expect(m.download).not.toHaveBeenCalled();
});
it("vérifie l’empreinte de la copie avant toute écriture", async () => {
  setup({ digest: "0".repeat(64) });
  await expect(archive()).rejects.toThrow();
  expect(m.upload).not.toHaveBeenCalled();
});
it("importe une copie indépendante dont le chemin est lié à la société", async () => {
  const id = await archive();
  expect(db.document.create).toHaveBeenCalledWith({
    data: expect.objectContaining({
      id,
      societyId: "s",
      storagePath: "documents/s/collecte/" + id + ".pdf",
      category: "diagnostic",
    }),
  });
  expect(m.remove).not.toHaveBeenCalled();
});
it("ne duplique pas un import confirmé", async () => {
  setup({ importedDocumentId: "d" });
  expect(await archive()).toBe("d");
  expect(m.upload).not.toHaveBeenCalled();
});
it("ne supprime que la copie concurrente non rattachée", async () => {
  db.transferFile.updateMany.mockResolvedValue({ count: 0 });
  db.document.findFirst.mockResolvedValue(null);
  await expect(archive()).rejects.toThrow();
  expect(m.remove).toHaveBeenCalledWith([m.upload.mock.calls[0][0]]);
});
