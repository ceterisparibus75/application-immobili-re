// Revue R18 : téléchargement borné à 30 s et distinction « fichier absent » /
// « échec passager » ; analyse du PDF toujours libérée.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { download, destroy, getText } = vi.hoisted(() => ({ download: vi.fn(), destroy: vi.fn(), getText: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: "https://stockage.invalid", SUPABASE_SERVICE_ROLE_KEY: "cle" } }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ storage: { from: () => ({ download }) } }) }));
vi.mock("pdf-parse", () => ({ PDFParse: class { getText = getText; destroy = destroy; } }));

import { DOCUMENT_DOWNLOAD_TIMEOUT_MS, downloadDocumentFile, isStorageNotFound, readPdfText } from "./document-fulltext";

describe("téléchargement d'un fichier du stockage", () => {
  beforeEach(() => { download.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  it("délai dépassé : échec passager après 30 s, téléchargement annulé", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    download.mockImplementation((_path: string, _opts: unknown, params: { signal: AbortSignal }) => {
      signal = params.signal;
      return new Promise(() => {});
    });
    const pending = downloadDocumentFile("documents/s/a.pdf");
    await vi.advanceTimersByTimeAsync(DOCUMENT_DOWNLOAD_TIMEOUT_MS);
    expect(await pending).toEqual({ ok: false, reason: "unavailable" });
    expect(signal?.aborted).toBe(true);
  });

  it("fichier absent (404 ou « Object not found ») : not-found", async () => {
    download.mockResolvedValueOnce({ data: null, error: { status: 404, statusCode: "404", message: "Not found" } });
    expect(await downloadDocumentFile("a")).toEqual({ ok: false, reason: "not-found" });
    download.mockResolvedValueOnce({ data: null, error: { status: 400, statusCode: "404", message: "Object not found" } });
    expect(await downloadDocumentFile("a")).toEqual({ ok: false, reason: "not-found" });
  });

  it("5xx, limite de débit, erreur réseau : échec passager", async () => {
    download.mockResolvedValueOnce({ data: null, error: { status: 503, statusCode: "503", message: "Service Unavailable" } });
    expect(await downloadDocumentFile("a")).toEqual({ ok: false, reason: "unavailable" });
    download.mockResolvedValueOnce({ data: null, error: { status: 429, statusCode: "429", message: "Too many requests" } });
    expect(await downloadDocumentFile("a")).toEqual({ ok: false, reason: "unavailable" });
    download.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await downloadDocumentFile("a")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("réussite", async () => {
    download.mockResolvedValueOnce({ data: new Blob(["%PDF"]), error: null });
    const res = await downloadDocumentFile("a");
    expect(res.ok).toBe(true);
  });

  it("isStorageNotFound n'accepte que l'absence confirmée", () => {
    expect(isStorageNotFound({ statusCode: "NoSuchKey" })).toBe(true);
    expect(isStorageNotFound({ status: 500, message: "Internal" })).toBe(false);
    expect(isStorageNotFound(null)).toBe(false);
  });
});

describe("lecture du texte d'un PDF", () => {
  beforeEach(() => { getText.mockReset(); destroy.mockReset(); destroy.mockResolvedValue(undefined); });

  it("analyse libérée après réussite comme après échec", async () => {
    getText.mockResolvedValueOnce({ text: "  Bail  " });
    expect(await readPdfText(Buffer.from("x"))).toBe("Bail");
    getText.mockRejectedValueOnce(new Error("illisible"));
    await expect(readPdfText(Buffer.from("x"))).rejects.toThrow("illisible");
    expect(destroy).toHaveBeenCalledTimes(2);
  });
});
