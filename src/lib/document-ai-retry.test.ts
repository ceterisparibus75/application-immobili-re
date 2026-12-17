import { describe, expect, it } from "vitest";
import {
  DOCUMENT_AI_MAX_ATTEMPTS,
  aiReadingDeferredData,
  aiReadingErrorLabel,
  aiReadingFailureData,
  aiReadingResetData,
  aiRetryCandidatesQuery,
  isAiReadingExhausted,
  isAiReadingStalled,
} from "./document-ai-retry";

describe("relance des lectures IA en erreur", () => {
  it("la tâche ne prend que les documents en erreur essayés moins de 3 fois, les moins essayés d'abord", () => {
    const query = aiRetryCandidatesQuery();
    expect(DOCUMENT_AI_MAX_ATTEMPTS).toBe(3);
    expect(query.where.OR[0]).toEqual({ aiStatus: "error" });
    expect(query.where).toMatchObject({
      aiRetryCount: { lt: 3 },
      storagePath: { not: null },
      deletedAt: null,
    });
    expect(query.where.mimeType.in).toContain("application/pdf");
    expect(query.orderBy[0]).toEqual({ aiRetryCount: "asc" });
    expect(query.take).toBe(20);
  });

  it("revue R15 — ni version d'un document supprimé dans la reprise", () => {
    const query = aiRetryCandidatesQuery();
    expect(query.where.AND).toEqual([{ OR: [{ versionOf: null }, { parentDocument: { deletedAt: null } }] }]);
  });

  it("A66 — la tâche reprend aussi les documents « pending » bloqués depuis plus de 30 minutes", () => {
    const now = new Date("2026-12-16T10:00:00Z");
    const cutoff = new Date("2026-12-16T09:30:00Z");
    const query = aiRetryCandidatesQuery(now);
    expect(query.where.OR).toContainEqual({
      aiStatus: "pending",
      createdAt: { lt: cutoff },
      OR: [{ aiLastErrorAt: null }, { aiLastErrorAt: { lt: cutoff } }],
    });
  });

  it("A66 — « pending » ancien = lecture bloquée (bouton réactivé), « pending » récent = en cours", () => {
    const now = new Date("2026-12-16T10:00:00Z");
    expect(isAiReadingStalled("pending", new Date("2026-12-16T09:00:00Z"), now)).toBe(true);
    expect(isAiReadingStalled("pending", "2026-12-16T09:45:00Z", now)).toBe(false);
    expect(isAiReadingStalled("pending", new Date("2026-12-16T09:00:00Z"), now, new Date("2026-12-16T09:50:00Z"))).toBe(false);
    expect(isAiReadingStalled("error", new Date("2026-12-01T09:00:00Z"), now)).toBe(false);
    expect(isAiReadingStalled("done", new Date("2026-12-01T09:00:00Z"), now)).toBe(false);
  });

  it("A66 — quota ou stockage : erreur datée sans essai compté", () => {
    const now = new Date("2026-12-16T10:00:00Z");
    expect(aiReadingDeferredData(now)).toEqual({ aiStatus: "error", aiLastErrorAt: now });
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
