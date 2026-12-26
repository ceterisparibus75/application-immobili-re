import { vi, it, expect, beforeEach, afterEach } from "vitest";
import { scanNext, checkTransferBytes } from "./transfer-scan";
const m = vi.hoisted(() => ({
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  scan: vi.fn(),
  revision: vi.fn(),
  storage: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { transferFile: m } }));
vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("./transfer-source", () => ({ validUploadPath: () => true }));
vi.mock("./society-storage", () => ({ isSocietyStoragePath: () => true }));
vi.mock("node:child_process", () => ({ default: { execFile: m.scan }, execFile: m.scan }));
vi.mock("./transfer", () => ({
  transferEnabled: () => true,
  TRANSFER_BUCKET: "uploads",
  transferRevision: m.revision,
  transferStorage: () => ({ storage: { from: () => ({ createSignedUrl: m.storage }) } }),
}));
beforeEach(() => {
  vi.resetAllMocks();
  m.findFirst.mockResolvedValue({
    id: "id",
    name: "d.pdf",
    path: "upload",
    size: BigInt(4),
    mime: "application/pdf",
    transfer: {},
    storageRevision: "v1",
  });
  m.updateMany.mockResolvedValue({ count: 1 });
  m.scan.mockImplementation((_, args, options, cb) => cb(null, args.at(-1) + ": OK", ""));
  m.storage.mockResolvedValue({ data: { signedUrl: "https://test.invalid/file" } });
  m.revision.mockResolvedValue("v1");
  vi.stubGlobal("fetch", async () => new Response("%PDF"));
});
afterEach(() => vi.unstubAllGlobals());
it("valide seulement après double contrôle et analyse", async () => {
  expect(await scanNext()).toBe("clean");
  expect(m.revision).toHaveBeenCalledTimes(2);
  expect(m.updateMany).toHaveBeenLastCalledWith(
    expect.objectContaining({
      data: { status: "CLEAN", digest: expect.stringMatching(/^[0-9a-f]{64}$/), storageRevision: "v1" },
    }),
  );
});
it("n'accepte pas un type incohérent", () => {
  expect(() => checkTransferBytes("d.pdf", "application/pdf", new Uint8Array([0, 2]))).toThrow();
});
it("diffère en cas de panne antivirus", async () => {
  m.scan.mockImplementation((_, args, options, cb) => cb({ code: 2 }, "", ""));
  expect(await scanNext()).toBe("retry");
});
it("refuse une alerte", async () => {
  m.scan.mockImplementation((_, args, options, cb) => cb({ code: 1 }, "alert FOUND", ""));
  expect(await scanNext()).toBe("rejected");
});
it("refuse le remplacement pendant l'analyse", async () => {
  m.revision.mockResolvedValueOnce("v1").mockResolvedValueOnce("v2");
  expect(await scanNext()).toBe("rejected");
});
it("ne double pas une analyse réservée", async () => {
  m.updateMany.mockResolvedValue({ count: 0 });
  expect(await scanNext()).toBe("busy");
  expect(m.scan).not.toHaveBeenCalled();
});
