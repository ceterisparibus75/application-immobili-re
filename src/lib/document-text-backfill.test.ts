// Décision « Extraire l'existant » (17/12/2026) : extraction de nuit du texte des
// dernières versions PDF sans texte. La sélection SQL est testée sur PostgreSQL
// embarqué (src/actions/document-postgres.test.ts) ; ici, le déroulé d'un passage.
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

const docs = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `d${i + 1}`, storagePath: `documents/s/d${i + 1}.pdf` }));
const ok = { ok: true, buffer: Buffer.from("%PDF") };
const writes = () => prismaMock.document.updateMany.mock.calls.map((c) => (c[0] as { where: { id: string; fullText: null }; data: { fullText: string } }));

describe("extraction de nuit du texte de l'existant", () => {
  beforeEach(() => {
    downloadDocumentFile.mockReset();
    readPdfText.mockReset();
    consumeAiQuota.mockReset();
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("texte extrait, PDF scanné marqué vide, PDF illisible marqué vide et compté en échec — jamais de quota IA", async () => {
    prismaMock.$queryRaw.mockResolvedValue(docs(3) as never);
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValueOnce("Bail commercial").mockResolvedValueOnce("").mockRejectedValueOnce(new Error("illisible"));
    const report = await runTextBackfill();
    expect(report).toEqual({ total: 3, extracted: 1, empty: 1, failed: 1, skipped: 0, stoppedReason: null });
    expect(writes()).toEqual([
      { where: { id: "d1", fullText: null }, data: { fullText: "Bail commercial" } },
      { where: { id: "d2", fullText: null }, data: { fullText: "" } },
      { where: { id: "d3", fullText: null }, data: { fullText: "" } },
    ]);
    expect(consumeAiQuota).not.toHaveBeenCalled();
  });

  it("texte écrit entre-temps par le dépôt : jamais écrasé", async () => {
    prismaMock.$queryRaw.mockResolvedValue(docs(1) as never);
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValue("texte");
    prismaMock.document.updateMany.mockResolvedValue({ count: 0 } as never);
    expect(await runTextBackfill()).toMatchObject({ extracted: 0, skipped: 1 });
  });

  it("stockage indisponible (3 échecs sans réussite) : passage arrêté, rien de marqué", async () => {
    prismaMock.$queryRaw.mockResolvedValue(docs(5) as never);
    downloadDocumentFile.mockResolvedValue({ ok: false, reason: "download-failed" });
    const report = await runTextBackfill();
    expect(report).toMatchObject({ total: 5, failed: 0, skipped: 5, stoppedReason: "storage-unavailable" });
    expect(downloadDocumentFile).toHaveBeenCalledTimes(3);
    expect(prismaMock.document.updateMany).not.toHaveBeenCalled();
  });

  it("fichier introuvable alors que le stockage répond : marqué, plus repris", async () => {
    prismaMock.$queryRaw.mockResolvedValue(docs(2) as never);
    downloadDocumentFile.mockResolvedValueOnce({ ok: false, reason: "download-failed" }).mockResolvedValueOnce(ok);
    readPdfText.mockResolvedValue("texte");
    const report = await runTextBackfill();
    expect(report).toMatchObject({ extracted: 1, failed: 1, skipped: 0 });
    expect(writes()).toContainEqual({ where: { id: "d1", fullText: null }, data: { fullText: "" } });
  });

  it("stockage non configuré : arrêt immédiat", async () => {
    prismaMock.$queryRaw.mockResolvedValue(docs(2) as never);
    downloadDocumentFile.mockResolvedValue({ ok: false, reason: "not-configured" });
    expect(await runTextBackfill()).toMatchObject({ skipped: 2, stoppedReason: "storage-unavailable" });
  });

  it("durée bornée : le reste attend le passage suivant", async () => {
    prismaMock.$queryRaw.mockResolvedValue(docs(3) as never);
    downloadDocumentFile.mockResolvedValue(ok);
    readPdfText.mockResolvedValue("texte");
    let t = 0;
    const clock = () => { const now = t; t += TEXT_BACKFILL_MAX_DURATION_MS; return now; };
    expect(await runTextBackfill({ clock })).toMatchObject({ extracted: 1, skipped: 2, stoppedReason: "time-limit" });
  });
});
