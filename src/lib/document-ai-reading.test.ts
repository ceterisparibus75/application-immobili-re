import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { analyzeDocument, consumeAiQuota, download } = vi.hoisted(() => ({
  analyzeDocument: vi.fn(),
  consumeAiQuota: vi.fn(),
  download: vi.fn(),
}));

vi.mock("@/lib/document-ai", () => ({ analyzeDocument }));
vi.mock("@/lib/ai-quota", () => ({ consumeAiQuota }));
import { AI_DISABLED_MESSAGE } from "@/lib/society-ai";
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "service-key" },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => ({ download }) } }),
}));

import { runDocumentAiReading } from "./document-ai-reading";
import { env } from "@/lib/env";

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

  it("IA désactivée pour la société (20/12/2026) : document sans lecture, ni erreur ni nouvel essai", async () => {
    consumeAiQuota.mockResolvedValue(AI_DISABLED_MESSAGE);
    const result = await runDocumentAiReading("doc-1", "soc-1");
    expect(result).toMatchObject({ ok: false, status: 403, code: "AI_DISABLED" });
    expect(analyzeDocument).not.toHaveBeenCalled();
    expect(prismaMock.document.updateMany).toHaveBeenCalledWith({
      where: { id: "doc-1", aiStatus: { in: ["pending", "error"] } },
      data: { aiStatus: null },
    });
  });

  it("A66 — quota atteint (429) : le document passe en erreur datée, sans lecture ni essai compté", async () => {
    consumeAiQuota.mockResolvedValue("Quota atteint");
    const result = await runDocumentAiReading("doc-1", "soc-1");
    expect(result).toMatchObject({ ok: false, status: 429, code: "AI_QUOTA_EXCEEDED" });
    expect(analyzeDocument).not.toHaveBeenCalled();
    expect(prismaMock.document.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.document.update).toHaveBeenLastCalledWith({
      where: { id: "doc-1" },
      data: { aiStatus: "error", aiLastErrorAt: expect.any(Date) },
    });
  });

  it("A66 — stockage indisponible (500) : le document ne reste pas « pending » et le quota n'est pas consommé", async () => {
    const mutableEnv = env as unknown as Record<string, string | undefined>;
    const saved = mutableEnv.SUPABASE_SERVICE_ROLE_KEY;
    mutableEnv.SUPABASE_SERVICE_ROLE_KEY = undefined;
    try {
      const result = await runDocumentAiReading("doc-1");
      expect(result).toMatchObject({ ok: false, status: 500, error: "Stockage non configuré" });
      expect(consumeAiQuota).not.toHaveBeenCalled();
      expect(prismaMock.document.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: { aiStatus: "pending" } })
      );
      expect(prismaMock.document.update).toHaveBeenLastCalledWith({
        where: { id: "doc-1" },
        data: { aiStatus: "error", aiLastErrorAt: expect.any(Date) },
      });
    } finally {
      mutableEnv.SUPABASE_SERVICE_ROLE_KEY = saved;
    }
  });

  it("chemin de fichier manquant : erreur, essai compté", async () => {
    prismaMock.document.findFirst.mockResolvedValue({
      id: "doc-1", societyId: "soc-1", storagePath: null, mimeType: "application/pdf", category: null,
    } as never);
    const result = await runDocumentAiReading("doc-1");
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(prismaMock.document.update).toHaveBeenLastCalledWith({
      where: { id: "doc-1" },
      data: { aiStatus: "error", aiRetryCount: { increment: 1 }, aiLastErrorAt: expect.any(Date) },
    });
  });

  it("restreint la recherche à la société de l'utilisateur", async () => {
    prismaMock.document.findFirst.mockResolvedValue(null);
    const result = await runDocumentAiReading("doc-1", "soc-2");
    expect(result).toMatchObject({ ok: false, status: 404 });
    expect(prismaMock.document.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: "doc-1", societyId: "soc-2" }) })
    );
  });
});

describe("revue R15 — document supprimé, version orpheline, document déjà lu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    consumeAiQuota.mockResolvedValue(null);
  });

  it("ne lit ni document supprimé ni version d'un document supprimé", async () => {
    prismaMock.document.findFirst.mockResolvedValue(null);
    const result = await runDocumentAiReading("doc-1", "soc-1");
    expect(result).toMatchObject({ ok: false, status: 404 });
    const where = (prismaMock.document.findFirst.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({
      id: "doc-1",
      societyId: "soc-1",
      deletedAt: null,
      OR: [{ versionOf: null }, { parentDocument: { deletedAt: null } }],
    });
    expect(consumeAiQuota).not.toHaveBeenCalled();
  });

  it("appel interne sur un document déjà lu : refus sans quota consommé", async () => {
    prismaMock.document.findFirst.mockResolvedValue({
      id: "doc-1", societyId: "soc-1", storagePath: "documents/soc-1/a.pdf", mimeType: "application/pdf", category: "bail", aiStatus: "done",
    } as never);
    const result = await runDocumentAiReading("doc-1", undefined, { skipIfRead: true });
    expect(result).toMatchObject({ ok: false, status: 409, code: "ALREADY_READ" });
    expect(consumeAiQuota).not.toHaveBeenCalled();
    expect(prismaMock.document.update).not.toHaveBeenCalled();
  });
});

describe("décision A du 17/12/2026 — dernière version seule", () => {
  const v2 = { id: "v2", societyId: "soc-1", storagePath: "documents/soc-1/v2.pdf", mimeType: "application/pdf", category: "bail", aiStatus: "pending", versionOf: "doc-1", versionNumber: 2 };
  beforeEach(() => {
    vi.clearAllMocks();
    consumeAiQuota.mockResolvedValue(null);
    prismaMock.document.findFirst.mockResolvedValue(v2 as never);
  });

  it("appel interne sur une version remplacée : ni lecture ni quota, plus « en cours »", async () => {
    prismaMock.document.count.mockResolvedValue(1);
    const result = await runDocumentAiReading("v2", undefined, { skipIfRead: true, skipIfSuperseded: true });
    expect(result).toMatchObject({ ok: false, status: 409, code: "SUPERSEDED" });
    expect(prismaMock.document.count).toHaveBeenCalledWith({
      where: { versionOf: "doc-1", id: { not: "v2" }, deletedAt: null, versionNumber: { gt: 2 } },
    });
    expect(consumeAiQuota).not.toHaveBeenCalled();
    expect(analyzeDocument).not.toHaveBeenCalled();
    expect(prismaMock.document.updateMany).toHaveBeenCalledWith({ where: { id: "v2", aiStatus: "pending" }, data: { aiStatus: null } });
  });

  it("document d'origine : les versions sont cherchées sous son identifiant", async () => {
    prismaMock.document.findFirst.mockResolvedValue({ ...v2, id: "doc-1", versionOf: null, versionNumber: 1 } as never);
    prismaMock.document.count.mockResolvedValue(0);
    download.mockResolvedValue({ data: null, error: { message: "absent" } });
    await runDocumentAiReading("doc-1", undefined, { skipIfSuperseded: true });
    expect(prismaMock.document.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ versionOf: "doc-1" }) }));
  });

  it("demande manuelle : la version remplacée reste analysable", async () => {
    prismaMock.document.count.mockResolvedValue(1);
    download.mockResolvedValue({ data: null, error: { message: "absent" } });
    await runDocumentAiReading("v2", "soc-1");
    expect(prismaMock.document.count).not.toHaveBeenCalled();
    expect(consumeAiQuota).toHaveBeenCalled();
  });
});
