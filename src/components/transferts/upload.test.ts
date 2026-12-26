import { beforeEach, describe, it, expect, vi } from "vitest";
import type { UploadOptions } from "tus-js-client";
import { uploadFile } from "./upload";
const stub = vi.hoisted(() => ({
  options: {} as UploadOptions,
  previous: vi.fn(),
  resume: vi.fn(),
  abort: vi.fn(),
  start: vi.fn(),
}));
vi.mock("tus-js-client", () => ({
  Upload: class {
    constructor(file: File, opts: UploadOptions) {
      stub.options = opts;
    }
    findPreviousUploads = stub.previous;
    resumeFromPreviousUpload = stub.resume;
    start = stub.start;
    abort = stub.abort;
  },
}));
const grant = {
  endpoint: "https://storage.example/upload/resumable/sign",
  bucket: "private",
  path: "s/t/f",
  token: "signature",
};
const file = new File(["data"], "Plan.pdf", { type: "application/pdf" });
const stored = {
  uploadUrl: grant.endpoint + "/partial",
  metadata: { objectName: grant.path, bucketName: grant.bucket },
  size: file.size,
};
beforeEach(() => {
  vi.clearAllMocks();
  stub.previous.mockResolvedValue([]);
  stub.abort.mockResolvedValue(undefined);
  stub.start.mockImplementation(() => stub.options.onSuccess?.({} as never));
});
describe("Reprise TUS", () => {
  it("reprend le dépôt correspondant, renouvelle la signature et limite les blocs à 6 Mio", async () => {
    stub.previous.mockResolvedValue([
      { ...stored, size: 1 },
      { ...stored, uploadUrl: "https://example.net/upload/resumable/old" },
      stored,
    ]);
    await uploadFile(file, grant, new AbortController().signal, vi.fn());
    expect(stub.resume).toHaveBeenCalledOnce();
    expect(stub.resume).toHaveBeenCalledWith(stored);
    expect(stub.options.headers).toEqual({ "x-signature": "signature" });
    expect(stub.options.metadata).toEqual({ ...stored.metadata, contentType: "application/pdf" });
    expect(stub.options.chunkSize).toBe(6 * 1024 * 1024);
    expect(stub.options.removeFingerprintOnSuccess).toBe(true);
    const id = await stub.options.fingerprint?.(file, stub.options);
    expect(id).toContain(grant.path);
    expect(id).not.toContain(grant.token);
  });
  it("suspend sans supprimer les octets déjà envoyés", async () => {
    const ctrl = new AbortController();
    stub.start.mockImplementationOnce(() => ctrl.abort());
    await expect(uploadFile(file, grant, ctrl.signal, vi.fn())).rejects.toThrow("suspendu");
    expect(stub.abort).toHaveBeenCalledWith();
  });
  it("ne lance aucun dépôt après une interruption pendant la récupération des accès", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(uploadFile(file, grant, ctrl.signal, vi.fn())).rejects.toThrow();
    expect(stub.start).not.toHaveBeenCalled();
  });
});
