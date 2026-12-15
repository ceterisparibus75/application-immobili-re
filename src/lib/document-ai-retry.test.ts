import { describe, expect, it } from "vitest";
import {
  DOCUMENT_AI_MAX_ATTEMPTS,
  aiReadingErrorLabel,
  aiReadingFailureData,
  aiReadingResetData,
  aiRetryCandidatesQuery,
  isAiReadingExhausted,
} from "./document-ai-retry";

describe("relance des lectures IA en erreur", () => {
  it("la tâche ne prend que les documents en erreur essayés moins de 3 fois, les moins essayés d'abord", () => {
    const query = aiRetryCandidatesQuery();
    expect(DOCUMENT_AI_MAX_ATTEMPTS).toBe(3);
    expect(query.where).toMatchObject({
      aiStatus: "error",
      aiRetryCount: { lt: 3 },
      storagePath: { not: null },
      deletedAt: null,
    });
    expect(query.where.mimeType.in).toContain("application/pdf");
    expect(query.orderBy[0]).toEqual({ aiRetryCount: "asc" });
    expect(query.take).toBe(20);
  });

  it("un échec incrémente le compteur et date l'erreur", () => {
    const now = new Date("2026-12-16T10:00:00Z");
    expect(aiReadingFailureData(now)).toEqual({ aiStatus: "error", aiRetryCount: { increment: 1 }, aiLastErrorAt: now });
  });

  it("un succès ou une relance manuelle remet le compteur à zéro", () => {
    expect(aiReadingResetData()).toEqual({ aiRetryCount: 0, aiLastErrorAt: null });
  });

  it("abandon après 3 échecs, seulement en erreur", () => {
    expect(isAiReadingExhausted("error", 2)).toBe(false);
    expect(isAiReadingExhausted("error", 3)).toBe(true);
    expect(isAiReadingExhausted("done", 5)).toBe(false);
  });

  it("libellés de l'état erreur", () => {
    expect(aiReadingErrorLabel(3)).toBe(
      "Lecture impossible après 3 essais — relancez après avoir vérifié le fichier"
    );
    expect(aiReadingErrorLabel(1)).toContain("1 essai sur 3");
    expect(aiReadingErrorLabel(2)).toContain("2 essais sur 3");
    expect(aiReadingErrorLabel(0)).toContain("nouvel essai automatique");
  });
});
