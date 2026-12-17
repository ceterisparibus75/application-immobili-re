// Extraction de nuit du texte des PDF restés sans texte (décisions du 17/12/2026 :
// « Extraire l'existant », « Lots jusqu'à 240 s », « Seulement si absent » ; revue
// R18). La sélection SQL est testée sur PostgreSQL embarqué
// (src/actions/document-postgres.test.ts) ; ici, le déroulé d'un passage.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { downloadDocumentFile, readPdfText, consumeAiQuota } = vi.hoisted(() => ({
  downloadDocumentFile: vi.fn(),
  readPdfText: vi.fn(),
  consumeAiQuota: vi.fn(),
}));
vi.mock("@/lib/document-fulltext", () => ({ downloadDocumentFile, readPdfText }));
vi.mock("@/lib/ai-quota", () => ({ consumeAiQuota }));

import { runTextBackfill, TEXT_BACKFILL_MAX_DURATION_MS } from "./document-text-backfill";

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
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("texte extrait, PDF scanné et PDF illisible marqués vides — jamais de quota IA", async () => {
    batches(docs(3));
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValueOnce("Bail commercial").mockResolvedValueOnce("").mockRejectedValueOnce(new Error("illisible"));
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

  it("revue R18 — panne du stockage après une réussite : rien de marqué, passage arrêté", async () => {
    batches(docs(25));
    downloadDocumentFile.mockResolvedValueOnce(ok).mockResolvedValue(unavailable);
    readPdfText.mockResolvedValue("texte");
    const report = await runTextBackfill();
    expect(report).toMatchObject({ extracted: 1, unavailable: 3, stoppedReason: "storage-unavailable" });
    expect(downloadDocumentFile).toHaveBeenCalledTimes(4);
    expect(marked()).toEqual([]);
  });

  it("revue R18 — échec passager isolé : le document reste en file", async () => {
    batches(docs(3));
    downloadDocumentFile.mockResolvedValueOnce(ok).mockResolvedValueOnce(unavailable).mockResolvedValueOnce(ok);
    readPdfText.mockResolvedValue("texte");
    const report = await runTextBackfill();
    expect(report).toMatchObject({ extracted: 2, unavailable: 1, stoppedReason: null });
    expect(writes().map((w) => w.where.id)).toEqual(["d1", "d3"]);
  });

  it("revue R18 — fichier absent confirmé (404) : marqué, plus repris", async () => {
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
    expect(await runTextBackfill()).toMatchObject({ total: 0, stoppedReason: "storage-unavailable" });
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });

  it("revue R18 — lots enchaînés, documents déjà tentés exclus de la sélection suivante", async () => {
    batches(docs(25), docs(25, 26), docs(3, 51));
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValue("texte");
    const report = await runTextBackfill();
    expect(report).toMatchObject({ total: 53, batches: 3, extracted: 53, stoppedReason: null });
    const third = prismaMock.$queryRaw.mock.calls[2][0] as unknown as { values: unknown[] };
    expect(third.values).toContainEqual(expect.arrayContaining(["d1", "d50"]));
  });

  it("revue R18 — durée contrôlée avant chaque document : arrêt avant 240 s, rien commencé au-delà", async () => {
    batches(docs(25), docs(25, 26));
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValue("texte");
    let t = 0;
    // Chaque contrôle de durée avance l'horloge de 10 s.
    const clock = () => { const now = t; t += 10_000; return now; };
    const report = await runTextBackfill({ clock });
    expect(report.stoppedReason).toBe("time-limit");
    expect(report.extracted).toBeGreaterThan(0);
    // Début à 0 ; contrôles à 10 s, 20 s… : le dernier document commencé l'est avant 240 s.
    expect(report.extracted).toBe(Math.floor(TEXT_BACKFILL_MAX_DURATION_MS / 10_000) - 2);
    expect(downloadDocumentFile).toHaveBeenCalledTimes(report.extracted);
  });
});
