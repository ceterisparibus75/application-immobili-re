import { describe, expect, it } from "vitest";
import {
  DOCUMENT_AI_MAX_ATTEMPTS,
  aiReadingDeferredData,
  aiReadingErrorLabel,
  aiReadingFailureData,
  aiReadingResetData,
  isAiReadingExhausted,
  isAiReadingStalled,
} from "./document-ai-retry";

describe("relance des lectures IA en erreur", () => {
  // Sélection de la tâche horaire : src/lib/document-ai-retry-candidates.test.ts.
  it("plafond de 3 essais", () => {
    expect(DOCUMENT_AI_MAX_ATTEMPTS).toBe(3);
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
