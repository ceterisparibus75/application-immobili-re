// Téléchargement borné et classement des réponses du stockage (décision « Selon le
// message » du 17/12/2026) ; erreurs propres au fichier (« Erreurs du fichier »,
// « Le marquer ») et analyse isolée dans un worker (« Lecture isolée »), sur de
// vrais PDF : fichiers de src/test/fixtures/pdf et PDF fabriqués (src/test/pdf-samples.ts).
// Vrai client supabase-js ; seul `fetch` est simulé, et il refuse toute adresse
// autre que stockage.invalid (aucun appel réseau).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormatError, InvalidPDFException, PasswordException, UnknownErrorException } from "pdf-parse";
import { compressedBombPdf, pdfFixture, textPdf } from "@/test/pdf-samples";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: "https://stockage.invalid", SUPABASE_SERVICE_ROLE_KEY: "cle" } }));

import {
  classifyStorageError,
  DOCUMENT_DOWNLOAD_TIMEOUT_MS,
  DOCUMENT_FULLTEXT_MAX_PAGES,
  DOCUMENT_FULLTEXT_PARSE_MAX_HEAP_MB,
  DOCUMENT_FULLTEXT_PARSE_TIMEOUT_MS,
  downloadDocumentFile,
  isPdfFileError,
  PdfAnalysisLimitError,
  readPdfText,
} from "./document-fulltext";

const failure = (promise: Promise<unknown>) => promise.then(() => null, (e: unknown) => e as Error & { details?: string });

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

describe("lecture du texte d'un PDF (worker isolé, vrai pdf-parse)", () => {
  it("texte d'un PDF ordinaire, sans repère de page", async () => {
    expect(await readPdfText(pdfFixture("texte-ok"))).toBe("Bonjour loyer");
  });

  it("PDF sans couche texte (scanné) : chaîne vide, jamais « -- 1 of 1 -- »", async () => {
    expect(await readPdfText(pdfFixture("blank"))).toBe("");
  });

  it("60 premières pages seulement, aucun repère « -- N of M -- »", async () => {
    expect(DOCUMENT_FULLTEXT_MAX_PAGES).toBe(60);
    const text = await readPdfText(textPdf(61));
    expect(text).toContain("Page 60");
    expect(text).not.toContain("Page 61");
    expect(text).not.toMatch(/-- \d+ of \d+ --/);
  });

  it("bornes par défaut : 30 s et 512 Mo de tas", () => {
    expect(DOCUMENT_FULLTEXT_PARSE_TIMEOUT_MS).toBe(30_000);
    expect(DOCUMENT_FULLTEXT_PARSE_MAX_HEAP_MB).toBe(512);
  });

  it("PDF à l'arbre de pages cassé (enfant qui n'est pas un dictionnaire) : erreur du fichier", async () => {
    const error = await failure(readPdfText(pdfFixture("kid-entier")));
    // Dépendance au texte de pdf.js : si ce test échoue après une mise à jour,
    // revoir `isPdfFileError`.
    expect(error?.name).toBe("UnknownErrorException");
    expect(error?.details).toMatch(/^FormatError: /);
    expect(isPdfFileError(error)).toBe(true);
  });

  it("PDF dont /Kids n'est pas un tableau : erreur du fichier", async () => {
    const error = await failure(readPdfText(pdfFixture("kids-non-tableau")));
    expect(error?.name).toBe("UnknownErrorException");
    expect(error?.details).toMatch(/^FormatError: /);
    expect(isPdfFileError(error)).toBe(true);
  });

  it("PDF chiffré, tronqué, pas un PDF : erreurs du fichier", async () => {
    expect((await failure(readPdfText(pdfFixture("chiffre-rc4")))))?.toMatchObject({ name: "PasswordException" });
    expect(isPdfFileError(await failure(readPdfText(pdfFixture("chiffre-rc4"))))).toBe(true);
    expect(isPdfFileError(await failure(readPdfText(pdfFixture("tronque"))))).toBe(true);
    expect(isPdfFileError(await failure(readPdfText(Buffer.from("ceci n'est pas un PDF"))))).toBe(true);
  });

  it("PDF piégé (flux compressé partagé par 60 pages) : analyse arrêtée au délai, erreur du fichier", async () => {
    const started = Date.now();
    const error = await failure(readPdfText(compressedBombPdf(1_000_000, 60), { timeoutMs: 1_500 }));
    expect(error).toBeInstanceOf(PdfAnalysisLimitError);
    expect(isPdfFileError(error)).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 30_000);

  // Vérifié avec Node 22 et plus (versions servies par Vercel). Avec Node 20 (CI GitHub), le PDF
  // piégé est lu sans atteindre ce plafond de tas : la protection reste le délai de 30 s, testé
  // juste au-dessus.
  it.skipIf(Number(process.versions.node.split(".")[0]) < 22)("plafond de mémoire du worker atteint : analyse arrêtée, erreur du fichier", async () => {
    const error = await failure(readPdfText(compressedBombPdf(1_000_000, 1), { maxHeapMb: 32, timeoutMs: 60_000 }));
    expect(error).toBeInstanceOf(PdfAnalysisLimitError);
    expect(error?.message).toContain("mémoire");
    expect(isPdfFileError(error)).toBe(true);
  }, 90_000);

  it("worker introuvable : pas une erreur du fichier", async () => {
    const error = await failure(readPdfText(pdfFixture("texte-ok"), { workerPath: "/inexistant/pdf-text-worker.mjs" }));
    expect(error).toBeInstanceOf(Error);
    expect(isPdfFileError(error)).toBe(false);
  });
});

describe("erreurs propres au fichier (classement)", () => {
  it("classes de pdf-parse : PDF invalide, protégé, format", () => {
    expect(isPdfFileError(new InvalidPDFException("Invalid PDF structure."))).toBe(true);
    expect(isPdfFileError(new PasswordException("No password given"))).toBe(true);
    expect(isPdfFileError(new FormatError("Bad FCHECK in flate stream"))).toBe(true);
  });
  it("texte trop long (RangeError) et bornes du worker : erreurs du fichier", () => {
    expect(isPdfFileError(new RangeError("Invalid string length"))).toBe(true);
    expect(isPdfFileError(new PdfAnalysisLimitError("délai"))).toBe(true);
  });
  it("erreur inconnue sans « FormatError: », module introuvable, erreur quelconque : pas une erreur du fichier", () => {
    expect(isPdfFileError(new UnknownErrorException("worker"))).toBe(false);
    expect(isPdfFileError(new UnknownErrorException("x", "TypeError: y"))).toBe(false);
    expect(isPdfFileError(Object.assign(new Error("Cannot find module 'pdfjs-dist'"), { code: "MODULE_NOT_FOUND" }))).toBe(false);
    expect(isPdfFileError(new TypeError("x is undefined"))).toBe(false);
    expect(isPdfFileError("InvalidPDFException")).toBe(false);
  });
});

describe("extraction au dépôt (mêmes bornes que la nuit)", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock("@/lib/prisma"); });

  it("PDF de plus de 50 Mo : non analysé, rien d'écrit ; PDF ordinaire : texte enregistré", async () => {
    vi.resetModules();
    const update = vi.fn();
    vi.doMock("@/lib/prisma", () => ({ prisma: { document: { update } } }));
    const mod = await import("./document-fulltext");
    const big = new Uint8Array(mod.DOCUMENT_FULLTEXT_MAX_FILE_SIZE + 1);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(big, { status: 200 })));
    await mod.extractAndStoreFullText("d1", "documents/s/gros.pdf");
    expect(update).not.toHaveBeenCalled();
    const small = pdfFixture("texte-ok");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(small), { status: 200 })));
    await mod.extractAndStoreFullText("d2", "documents/s/petit.pdf");
    expect(update).toHaveBeenCalledWith({ where: { id: "d2" }, data: { fullText: "Bonjour loyer" } });
  });
});
