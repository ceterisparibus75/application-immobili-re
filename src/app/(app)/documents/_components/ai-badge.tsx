"use client";

import { useState } from "react";
import { Loader2, Sparkles, AlertCircle } from "lucide-react";
import { aiReadingErrorLabel, isAiReadingExhausted } from "@/lib/document-ai-retry";

export function AiBadge({ status, id, retryCount = 0 }: { status: string | null | undefined; id?: string; retryCount?: number }) {
  const [localStatus, setLocalStatus] = useState(status);
  // Le statut suit la fiche quand elle est relue (relance depuis la fiche).
  const [lastStatus, setLastStatus] = useState(status);
  if (status !== lastStatus) {
    setLastStatus(status);
    setLocalStatus(status);
  }
  const [retrying, setRetrying] = useState(false);

  async function retry() {
    if (!id || retrying) return;
    setRetrying(true);
    setLocalStatus("pending");
    try {
      const res = await fetch(`/api/documents/${id}/analyze`, { method: "POST" });
      setLocalStatus(res.ok ? "done" : "error");
    } catch {
      setLocalStatus("error");
    } finally {
      setRetrying(false);
    }
  }

  if (!localStatus) return null;

  if (localStatus === "pending") {
    return (
      <span className="flex items-center gap-1 text-muted-foreground text-xs">
        <Loader2 className={`h-3 w-3 ${retrying ? "animate-spin" : ""}`} />
        {retrying ? "Analyse…" : "Analyse…"}
        {id && !retrying && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); void retry(); }}
            className="underline hover:text-foreground"
            title="Relancer l'analyse IA"
          >
            relancer
          </button>
        )}
      </span>
    );
  }
  if (localStatus === "done") {
    return (
      <span className="flex items-center gap-0.5 text-highlight text-xs font-medium" title="Analysé par IA">
        <Sparkles className="h-3 w-3" />IA
      </span>
    );
  }
  if (localStatus === "error") {
    // Relance : bouton « Relancer la lecture » de la fiche (AiReadingError), qui
    // remet le compteur d'essais à 0.
    const label = aiReadingErrorLabel(retryCount);
    return (
      <span className="flex items-center gap-0.5 text-danger text-xs" title={label}>
        <AlertCircle aria-hidden="true" className="h-3 w-3" />
        {isAiReadingExhausted("error", retryCount) ? "Lecture impossible" : "Échec"}
        <span className="sr-only"> — {label}</span>
      </span>
    );
  }
  return null;
}
