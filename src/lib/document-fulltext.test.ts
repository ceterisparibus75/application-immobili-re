// Revues R18 et R19 : téléchargement borné, classement des réponses du stockage
// (décision « Selon le message » du 17/12/2026), erreurs propres au fichier
// (décision « Erreurs du fichier »), analyse limitée aux 60 premières pages.
// Vrai client supabase-js ; seul `fetch` est simulé, et il refuse toute adresse
// autre que stockage.invalid (aucun appel réseau).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormatError, InvalidPDFException, PasswordException, UnknownErrorException } from "pdf-parse";

const { destroy, getText } = vi.hoisted(() => ({ destroy: vi.fn(), getText: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: "https://stockage.invalid", SUPABASE_SERVICE_ROLE_KEY: "cle" } }));

import {
  classifyStorageError,
  DOCUMENT_DOWNLOAD_TIMEOUT_MS,
  DOCUMENT_FULLTEXT_MAX_PAGES,
  downloadDocumentFile,
  isPdfFileError,
  readPdfText,
} from "./document-fulltext";

type Answer = (url: string, init?: RequestInit) => Promise<Response>;
let answer: Answer;
const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (new URL(url).hostname !== "stockage.invalid") throw new Error(`Réseau refusé pendant les tests : ${url}`);
  return answer(url, init);
});
const json = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("téléchargement d'un fichier du stockage (vrai client supabase-js)", () => {
  beforeEach(() => {
    fakeFetch.mockClear();
    vi.stubGlobal("fetch", fakeFetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("réussite", async () => {
    answer = async () => new Response("%PDF-1.4", { status: 200 });
    const res = await downloadDocumentFile("documents/s/a.pdf");
    expect(res).toMatchObject({ ok: true });
    expect(String(fakeFetch.mock.calls[0][0])).toContain("stockage.invalid/storage/v1/object/documents/documents/s/a.pdf");
  });

  it("« Object not found » (réponse réelle : 400, code 404) : fichier absent", async () => {
    answer = json(400, { statusCode: "404", error: "not_found", message: "Object not found" });
    expect(await downloadDocumentFile("a")).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("NoSuchKey : fichier absent", async () => {
    answer = json(404, { code: "NoSuchKey", message: "The specified key does not exist." });
    expect(await downloadDocumentFile("a")).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("« Bucket not found » : configuration en cause, jamais « absent »", async () => {
    answer = json(400, { statusCode: "404", error: "Bucket not found", message: "Bucket not found" });
    expect(await downloadDocumentFile("a")).toMatchObject({ ok: false, reason: "misconfigured" });
  });

  it("NoSuchBucket : configuration en cause", async () => {
    answer = json(404, { code: "NoSuchBucket", message: "The specified bucket does not exist" });
    expect(await downloadDocumentFile("a")).toMatchObject({ ok: false, reason: "misconfigured" });
  });

  it("page HTML 404 (mauvaise adresse) : configuration en cause", async () => {
    answer = async () => new Response("<html><body>404</body></html>", { status: 404, statusText: "Not Found", headers: { "Content-Type": "text/html" } });
    expect(await downloadDocumentFile("a")).toMatchObject({ ok: false, reason: "misconfigured" });
  });

  it("404 nu sans message reconnu : jamais « absent »", async () => {
    answer = json(404, { message: "Not found" });
    const res = await downloadDocumentFile("a");
    expect(res).toMatchObject({ ok: false, reason: "misconfigured" });
  });

  it("clé refusée (403) : configuration en cause", async () => {
    answer = json(403, { statusCode: "403", message: "new row violates row-level security policy" });
    expect(await downloadDocumentFile("a")).toMatchObject({ ok: false, reason: "misconfigured" });
  });

  it("5xx, 429, erreur réseau : échec passager", async () => {
    answer = json(503, { message: "Service Unavailable" });
    expect(await downloadDocumentFile("a")).toMatchObject({ ok: false, reason: "unavailable" });
    answer = json(429, { message: "Too many requests" });
    expect(await downloadDocumentFile("a")).toMatchObject({ ok: false, reason: "unavailable" });
    answer = async () => { throw new TypeError("fetch failed"); };
    expect(await downloadDocumentFile("a")).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("délai dépassé : échec passager après 30 s, requête annulée", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    answer = (_url, init) => {
      signal = init?.signal;
      return new Promise(() => {});
    };
    const pending = downloadDocumentFile("documents/s/a.pdf");
    await vi.advanceTimersByTimeAsync(DOCUMENT_DOWNLOAD_TIMEOUT_MS);
    expect(await pending).toMatchObject({ ok: false, reason: "unavailable" });
    expect(signal?.aborted).toBe(true);
  });

  it("délai choisi par l'appelant (60 s la nuit) : rien n'est coupé à 30 s", async () => {
    vi.useFakeTimers();
    let release: (r: Response) => void = () => {};
    answer = () => new Promise((resolve) => { release = resolve; });
    const pending = downloadDocumentFile("a", 60_000);
    await vi.advanceTimersByTimeAsync(45_000);
    release(new Response("%PDF", { status: 200 }));
    expect(await pending).toMatchObject({ ok: true });
  });
});

describe("classement des erreurs du stockage", () => {
  it("absent seulement sur le message exact ou NoSuchKey", () => {
    expect(classifyStorageError({ status: 400, statusCode: "404", message: "Object not found" })).toBe("not-found");
    expect(classifyStorageError({ statusCode: "NoSuchKey", message: "x" })).toBe("not-found");
    expect(classifyStorageError({ status: 404, statusCode: "404", message: "Not Found" })).toBe("misconfigured");
    expect(classifyStorageError({ status: 404, message: "Object not found in bucket list" })).toBe("misconfigured");
    expect(classifyStorageError({ status: 500, message: "Internal" })).toBe("unavailable");
    expect(classifyStorageError(null)).toBe("unavailable");
  });
});

describe("lecture du texte d'un PDF", () => {
  beforeEach(() => {
    getText.mockReset();
    destroy.mockReset();
    destroy.mockResolvedValue(undefined);
  });

  it("vrai pdf-parse : un fichier qui n'est pas un PDF lève une erreur du fichier", async () => {
    const error = await readPdfText(Buffer.from("ceci n'est pas un PDF")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(isPdfFileError(error)).toBe(true);
  });

  it("60 premières pages seulement, analyse libérée après réussite comme après échec", async () => {
    vi.resetModules();
    vi.doMock("pdf-parse", () => ({ PDFParse: class { getText = getText; destroy = destroy; } }));
    try {
      const { readPdfText: read } = await import("./document-fulltext");
      getText.mockResolvedValueOnce({ text: "  Bail  " });
      expect(await read(Buffer.from("x"))).toBe("Bail");
      expect(getText).toHaveBeenCalledWith({ first: DOCUMENT_FULLTEXT_MAX_PAGES });
      expect(DOCUMENT_FULLTEXT_MAX_PAGES).toBe(60);
      getText.mockRejectedValueOnce(new Error("illisible"));
      await expect(read(Buffer.from("x"))).rejects.toThrow("illisible");
      expect(destroy).toHaveBeenCalledTimes(2);
    } finally {
      vi.doUnmock("pdf-parse");
    }
  });
});

describe("erreurs propres au fichier (vraies classes de pdf-parse)", () => {
  it("PDF invalide : erreur du fichier", () => {
    expect(isPdfFileError(new InvalidPDFException("Invalid PDF structure."))).toBe(true);
  });
  it("PDF protégé par mot de passe : erreur du fichier", () => {
    expect(isPdfFileError(new PasswordException("No password given"))).toBe(true);
  });
  it("structure corrompue : erreur du fichier", () => {
    expect(isPdfFileError(new FormatError("Bad FCHECK in flate stream"))).toBe(true);
  });
  it("erreur inconnue, module introuvable, erreur quelconque : pas une erreur du fichier", () => {
    expect(isPdfFileError(new UnknownErrorException("worker"))).toBe(false);
    expect(isPdfFileError(Object.assign(new Error("Cannot find module 'pdfjs-dist'"), { code: "MODULE_NOT_FOUND" }))).toBe(false);
    expect(isPdfFileError(new TypeError("x is undefined"))).toBe(false);
    expect(isPdfFileError("InvalidPDFException")).toBe(false);
  });
});

describe("extraction au dépôt (revue R19 : mêmes bornes que la nuit)", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock("pdf-parse"); vi.doUnmock("@/lib/prisma"); });

  it("PDF de plus de 50 Mo : non analysé, rien d'écrit (la nuit ne le reprend pas non plus)", async () => {
    vi.resetModules();
    const update = vi.fn();
    vi.doMock("@/lib/prisma", () => ({ prisma: { document: { update } } }));
    vi.doMock("pdf-parse", () => ({ PDFParse: class { getText = getText; destroy = destroy; } }));
    getText.mockReset();
    destroy.mockReset();
    destroy.mockResolvedValue(undefined);
    getText.mockResolvedValue({ text: "texte" });
    const mod = await import("./document-fulltext");
    const big = new Uint8Array(mod.DOCUMENT_FULLTEXT_MAX_FILE_SIZE + 1);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(big, { status: 200 })));
    await mod.extractAndStoreFullText("d1", "documents/s/gros.pdf");
    expect(getText).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("%PDF", { status: 200 })));
    await mod.extractAndStoreFullText("d2", "documents/s/petit.pdf");
    expect(getText).toHaveBeenCalledWith({ first: 60 });
    expect(update).toHaveBeenCalledWith({ where: { id: "d2" }, data: { fullText: "texte" } });
  });
});
