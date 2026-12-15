import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { analyzeDocument, consumeAiQuota, download } = vi.hoisted(() => ({
  analyzeDocument: vi.fn(),
  consumeAiQuota: vi.fn(),
  download: vi.fn(),
}));

vi.mock("@/lib/document-ai", () => ({ analyzeDocument }));
vi.mock("@/lib/ai-quota", () => ({ consumeAiQuota }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "service-key" },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => ({ download }) } }),
}));

import { runDocumentAiReading } from "./document-ai-reading";

describe("lecture IA d'un document : compteur d'essais", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    consumeAiQuota.mockResolvedValue(null);
    download.mockResolvedValue({ data: new Blob(["%PDF"]), error: null });
    prismaMock.document.findFirst.mockResolvedValue({
      id: "doc-1",
      societyId: "soc-1",
      storagePath: "documents/soc-1/general/doc.pdf",
      mimeType: "application/pdf",
      category: "bail",
    } as never);
    prismaMock.document.update.mockResolvedValue({} as never);
  });

  it("un succès remet le compteur à zéro", async () => {
    analyzeDocument.mockResolvedValue({ summary: "Bail", tags: ["bail"], metadata: {} });
    const result = await runDocumentAiReading("doc-1", "soc-1");
    expect(result.ok).toBe(true);
    expect(prismaMock.document.update).toHaveBeenLastCalledWith({
      where: { id: "doc-1" },
      data: expect.objectContaining({ aiStatus: "done", aiRetryCount: 0, aiLastErrorAt: null }),
    });
  });

  it("un échec de lecture incrémente le compteur", async () => {
    analyzeDocument.mockRejectedValue(new Error("illisible"));
    const result = await runDocumentAiReading("doc-1");
    expect(result).toMatchObject({ ok: false, status: 500 });
    expect(prismaMock.document.update).toHaveBeenLastCalledWith({
      where: { id: "doc-1" },
      data: { aiStatus: "error", aiRetryCount: { increment: 1 }, aiLastErrorAt: expect.any(Date) },
    });
  });

  it("un échec de téléchargement compte aussi", async () => {
    download.mockResolvedValue({ data: null, error: { message: "absent" } });
    await runDocumentAiReading("doc-1");
    expect(prismaMock.document.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ aiRetryCount: { increment: 1 } }) })
    );
    expect(analyzeDocument).not.toHaveBeenCalled();
  });

  it("quota atteint : ni lecture ni essai compté", async () => {
    consumeAiQuota.mockResolvedValue("Quota atteint");
    const result = await runDocumentAiReading("doc-1", "soc-1");
    expect(result).toMatchObject({ ok: false, status: 429, code: "AI_QUOTA_EXCEEDED" });
    expect(prismaMock.document.update).not.toHaveBeenCalled();
  });

  it("restreint la recherche à la société de l'utilisateur", async () => {
    prismaMock.document.findFirst.mockResolvedValue(null);
    const result = await runDocumentAiReading("doc-1", "soc-2");
    expect(result).toMatchObject({ ok: false, status: 404 });
    expect(prismaMock.document.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "doc-1", societyId: "soc-2" } })
    );
  });
});
