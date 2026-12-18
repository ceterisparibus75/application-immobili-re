// Extraction de nuit du texte des PDF restés sans texte (décisions du 17/12/2026 :
// « Extraire l'existant », « Lots jusqu'à 240 s », « Seulement si absent », « Selon
// le message », « Erreurs du fichier », « Le marquer », « Lecture isolée », « Arrêt
// sans réussite »). La sélection SQL est testée sur PostgreSQL embarqué
// (src/actions/document-postgres.test.ts) ; ici, le déroulé d'un passage.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FormatError, InvalidPDFException, PasswordException } from "pdf-parse";
import { prismaMock } from "@/test/mocks/prisma";
import { pdfFixture } from "@/test/pdf-samples";

const { downloadDocumentFile, readPdfText, consumeAiQuota, reportError, actual } = vi.hoisted(() => ({
  downloadDocumentFile: vi.fn(),
  readPdfText: vi.fn(),
  consumeAiQuota: vi.fn(),
  reportError: vi.fn(),
  actual: {} as { readPdfText?: (buffer: Buffer) => Promise<string> },
}));
vi.mock("@/lib/document-fulltext", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/document-fulltext")>();
  actual.readPdfText = original.readPdfText;
  // Vrai `isPdfFileError` et vraies constantes ; téléchargement et analyse simulés
  // (l'analyse réelle, dans son worker, est branchée par test quand il le faut).
  return { ...original, downloadDocumentFile, readPdfText };
});
vi.mock("@/lib/ai-quota", () => ({ consumeAiQuota }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError }));

import { PdfAnalysisLimitError } from "@/lib/document-fulltext";
import {
  runTextBackfill,
  TEXT_BACKFILL_DOWNLOAD_TIMEOUT_MS,
  TEXT_BACKFILL_MAX_DURATION_MS,
  TEXT_BACKFILL_MAX_FILE_SIZE,
} from "./document-text-backfill";

const docs = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ id: `d${i + from}`, storagePath: `documents/s/d${i + from}.pdf` }));
const ok = { ok: true, buffer: Buffer.from("%PDF") };
const unavailable = { ok: false, reason: "unavailable" };
const writes = () => prismaMock.document.updateMany.mock.calls.map((c) => c[0] as { where: { id: string; fullText: null }; data: { fullText: string } });
const marked = () => writes().filter((w) => w.data.fullText === "").map((w) => w.where.id);
/** Lots successifs puis plus rien. */
const batches = (...lots: Array<Array<{ id: string; storagePath: string }>>) => {
  for (const lot of lots) prismaMock.$queryRaw.mockResolvedValueOnce(lot as never);
  prismaMock.$queryRaw.mockResolvedValue([] as never);
};

describe("extraction de nuit du texte des PDF sans texte", () => {
  beforeEach(() => {
    downloadDocumentFile.mockReset();
    readPdfText.mockReset();
    consumeAiQuota.mockReset();
    reportError.mockReset();
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("texte extrait, PDF scanné et PDF invalide marqués vides — jamais de quota IA", async () => {
    batches(docs(3));
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValueOnce("Bail commercial").mockResolvedValueOnce("").mockRejectedValueOnce(new InvalidPDFException("Invalid PDF structure."));
    const report = await runTextBackfill();
    expect(report).toMatchObject({ total: 3, batches: 1, extracted: 1, empty: 1, unreadable: 1, missing: 0, unavailable: 0, stoppedReason: null });
    expect(writes()).toEqual([
      { where: { id: "d1", fullText: null }, data: { fullText: "Bail commercial" } },
      { where: { id: "d2", fullText: null }, data: { fullText: "" } },
      { where: { id: "d3", fullText: null }, data: { fullText: "" } },
    ]);
    expect(consumeAiQuota).not.toHaveBeenCalled();
  });

  it("texte écrit entre-temps par le dépôt : jamais écrasé", async () => {
    batches(docs(1));
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValue("texte");
    prismaMock.document.updateMany.mockResolvedValue({ count: 0 } as never);
    expect(await runTextBackfill()).toMatchObject({ extracted: 0, skipped: 1 });
  });

  it("panne du stockage après une réussite : rien de marqué, passage arrêté", async () => {
    batches(docs(25));
    downloadDocumentFile.mockResolvedValueOnce(ok).mockResolvedValue(unavailable);
    readPdfText.mockResolvedValue("texte");
    const report = await runTextBackfill();
    expect(report).toMatchObject({ extracted: 1, unavailable: 3, stoppedReason: "storage-unavailable" });
    expect(downloadDocumentFile).toHaveBeenCalledTimes(4);
    expect(marked()).toEqual([]);
  });

  it("échec passager isolé : le document reste en file", async () => {
    batches(docs(3));
    downloadDocumentFile.mockResolvedValueOnce(ok).mockResolvedValueOnce(unavailable).mockResolvedValueOnce(ok);
    readPdfText.mockResolvedValue("texte");
    const report = await runTextBackfill();
    expect(report).toMatchObject({ extracted: 2, unavailable: 1, stoppedReason: null });
    expect(writes().map((w) => w.where.id)).toEqual(["d1", "d3"]);
  });

  it("fichier absent confirmé (404) : marqué, plus repris", async () => {
    batches(docs(2));
    downloadDocumentFile.mockResolvedValueOnce({ ok: false, reason: "not-found" }).mockResolvedValueOnce(ok);
    readPdfText.mockResolvedValue("texte");
    const report = await runTextBackfill();
    expect(report).toMatchObject({ extracted: 1, missing: 1, unavailable: 0 });
    expect(marked()).toEqual(["d1"]);
  });

  it("les fichiers absents ne comptent pas dans les échecs consécutifs", async () => {
    batches(docs(5));
    downloadDocumentFile
      .mockResolvedValueOnce(unavailable).mockResolvedValueOnce(unavailable)
      .mockResolvedValueOnce({ ok: false, reason: "not-found" })
      .mockResolvedValueOnce(unavailable).mockResolvedValueOnce(ok);
    readPdfText.mockResolvedValue("texte");
    expect(await runTextBackfill()).toMatchObject({ unavailable: 3, missing: 1, extracted: 1, stoppedReason: null });
  });

  it("stockage non configuré : arrêt immédiat, rien de tenté", async () => {
    batches(docs(2));
    downloadDocumentFile.mockResolvedValue({ ok: false, reason: "not-configured" });
    expect(await runTextBackfill()).toMatchObject({ total: 0, stoppedReason: "storage-misconfigured" });
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });

  it("téléchargement de nuit limité à 60 s (le dépôt s'arrête à 30 s)", async () => {
    batches(docs(1));
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValue("texte");
    await runTextBackfill();
    expect(TEXT_BACKFILL_DOWNLOAD_TIMEOUT_MS).toBe(60_000);
    expect(downloadDocumentFile).toHaveBeenCalledWith("documents/s/d1.pdf", 60_000);
  });

  it("« Bucket not found », 404 nu, page HTML avant toute réussite : arrêt immédiat, rien de marqué, signalé", async () => {
    batches(docs(3));
    const cause = { status: 400, message: "Bucket not found" };
    downloadDocumentFile.mockResolvedValue({ ok: false, reason: "misconfigured", error: cause });
    const report = await runTextBackfill();
    expect(report).toMatchObject({ total: 0, refused: 0, stoppedReason: "storage-misconfigured" });
    expect(downloadDocumentFile).toHaveBeenCalledTimes(1);
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledWith("cron/extract-document-text", cause, { documentId: "d1" });
  });

  it("décision « Arrêt sans réussite » — refus d'un seul fichier après une réussite : écarté pour le passage, non marqué, signalé, le passage continue", async () => {
    batches(docs(3));
    const cause = { status: 400, statusCode: "404", message: "The specified key does not exist." };
    downloadDocumentFile.mockResolvedValueOnce(ok).mockResolvedValueOnce({ ok: false, reason: "misconfigured", error: cause }).mockResolvedValueOnce(ok);
    readPdfText.mockResolvedValue("texte");
    const report = await runTextBackfill();
    expect(report).toMatchObject({ total: 3, extracted: 2, refused: 1, stoppedReason: null });
    expect(writes().map((w) => w.where.id)).toEqual(["d1", "d3"]);
    expect(marked()).toEqual([]);
    expect(reportError).toHaveBeenCalledWith("cron/extract-document-text", cause, { documentId: "d2" });
    // Écarté des lots suivants du même passage.
    const second = prismaMock.$queryRaw.mock.calls[1][0] as unknown as { values: unknown[] };
    expect(second.values).toContainEqual(expect.arrayContaining(["d2"]));
  });

  it("stockage non configuré, même après une réussite : arrêt immédiat", async () => {
    batches(docs(2));
    downloadDocumentFile.mockResolvedValueOnce(ok).mockResolvedValueOnce({ ok: false, reason: "not-configured" });
    readPdfText.mockResolvedValue("texte");
    expect(await runTextBackfill()).toMatchObject({ total: 1, extracted: 1, stoppedReason: "storage-misconfigured" });
  });

  it("décision « Le marquer » — vrais PDF à l'arbre de pages cassé, analysés dans le worker : marqués, le passage continue", async () => {
    batches(docs(3));
    downloadDocumentFile
      .mockResolvedValueOnce({ ok: true, buffer: pdfFixture("kid-entier") })
      .mockResolvedValueOnce({ ok: true, buffer: pdfFixture("kids-non-tableau") })
      .mockResolvedValueOnce({ ok: true, buffer: pdfFixture("texte-ok") });
    readPdfText.mockImplementation((buffer: Buffer) => actual.readPdfText!(buffer));
    const report = await runTextBackfill();
    expect(report).toMatchObject({ total: 3, unreadable: 2, extracted: 1, stoppedReason: null });
    expect(marked()).toEqual(["d1", "d2"]);
    expect(writes()[2]).toEqual({ where: { id: "d3", fullText: null }, data: { fullText: "Bonjour loyer" } });
    expect(reportError).not.toHaveBeenCalled();
  }, 30_000);

  it("vrai PDF scanné (sans couche texte) : marqué vide, compté « empty »", async () => {
    batches(docs(1));
    downloadDocumentFile.mockResolvedValue({ ok: true, buffer: pdfFixture("blank") });
    readPdfText.mockImplementation((buffer: Buffer) => actual.readPdfText!(buffer));
    expect(await runTextBackfill()).toMatchObject({ empty: 1, extracted: 0 });
    expect(marked()).toEqual(["d1"]);
  }, 30_000);

  it.each([
    ["PDF invalide", () => new InvalidPDFException("Invalid PDF structure.")],
    ["PDF protégé", () => new PasswordException("No password given")],
    ["PDF corrompu", () => new FormatError("Bad FCHECK in flate stream")],
    ["structure corrompue signalée par pdf.js", () => Object.assign(new Error("Page dictionary kids object is not an array."), { name: "UnknownErrorException", details: "FormatError: Page dictionary kids object is not an array." })],
    ["texte trop long", () => new RangeError("Invalid string length")],
    ["analyse trop longue ou trop gourmande", () => new PdfAnalysisLimitError("Analyse du PDF arrêtée après 30 s")],
  ])("%s : erreur du fichier, marqué traité", async (_label, make) => {
    batches(docs(1));
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockRejectedValue(make());
    expect(await runTextBackfill()).toMatchObject({ total: 1, unreadable: 1, stoppedReason: null });
    expect(marked()).toEqual(["d1"]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    ["module introuvable", () => Object.assign(new Error("Cannot find module 'pdfjs-dist'"), { code: "MODULE_NOT_FOUND" })],
    ["erreur inattendue", () => new TypeError("Cannot read properties of undefined")],
  ])("%s : analyse impossible, arrêt sans rien marquer, signalé", async (_label, make) => {
    batches(docs(3));
    downloadDocumentFile.mockResolvedValue(ok);
    const error = make();
    readPdfText.mockResolvedValueOnce("texte").mockRejectedValue(error);
    const report = await runTextBackfill();
    expect(report).toMatchObject({ total: 1, extracted: 1, unreadable: 0, stoppedReason: "parser-unavailable" });
    expect(readPdfText).toHaveBeenCalledTimes(2);
    expect(marked()).toEqual([]);
    expect(reportError).toHaveBeenCalledWith("cron/extract-document-text", error, { documentId: "d2" });
  });

  it("PDF de plus de 50 Mo : taille enregistrée, non analysé, rien de marqué", async () => {
    batches(docs(2));
    const big = { ok: true, buffer: { length: TEXT_BACKFILL_MAX_FILE_SIZE + 1 } };
    downloadDocumentFile.mockResolvedValueOnce(big).mockResolvedValueOnce(ok);
    readPdfText.mockResolvedValue("texte");
    const report = await runTextBackfill();
    expect(report).toMatchObject({ total: 2, tooLarge: 1, extracted: 1 });
    expect(readPdfText).toHaveBeenCalledTimes(1);
    expect(prismaMock.document.updateMany).toHaveBeenCalledWith({ where: { id: "d1" }, data: { fileSize: TEXT_BACKFILL_MAX_FILE_SIZE + 1 } });
    expect(marked()).toEqual([]);
  });

  it("lots enchaînés, documents déjà tentés exclus de la sélection suivante", async () => {
    batches(docs(25), docs(25, 26), docs(3, 51));
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValue("texte");
    const report = await runTextBackfill();
    expect(report).toMatchObject({ total: 53, batches: 3, extracted: 53, stoppedReason: null });
    const third = prismaMock.$queryRaw.mock.calls[2][0] as unknown as { values: unknown[] };
    expect(third.values).toContainEqual(expect.arrayContaining(["d1", "d50"]));
  });

  it("durée contrôlée avant chaque document : rien commencé après 180 s", async () => {
    batches(docs(25), docs(25, 26));
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValue("texte");
    let t = 0;
    // Chaque contrôle de durée avance l'horloge de 10 s.
    const clock = () => { const now = t; t += 10_000; return now; };
    const report = await runTextBackfill({ clock });
    expect(report.stoppedReason).toBe("time-limit");
    expect(report.extracted).toBeGreaterThan(0);
    // Début à 0 ; contrôles à 10 s, 20 s… : le dernier document commencé l'est avant 180 s.
    expect(TEXT_BACKFILL_MAX_DURATION_MS).toBe(180_000);
    expect(report.extracted).toBe(Math.floor(TEXT_BACKFILL_MAX_DURATION_MS / 10_000) - 2);
    expect(downloadDocumentFile).toHaveBeenCalledTimes(report.extracted);
  });
});
