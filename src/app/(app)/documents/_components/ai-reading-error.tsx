"use client";

import { useState } from "react";
import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { relaunchDocumentAiReading } from "@/actions/document";
import { aiReadingErrorLabel, isAiReadingExhausted } from "@/lib/document-ai-retry";

/**
 * État « erreur » de la lecture IA sur la fiche d'un document : libellé selon le
 * nombre d'essais et bouton « Relancer la lecture » (remet le compteur à 0 et
 * relance aussitôt, `relaunchDocumentAiReading`).
 */
export function AiReadingError({
  societyId,
  documentId,
  retryCount,
  onSuccess,
  onSettled,
}: {
  societyId: string;
  documentId: string;
  retryCount: number;
  onSuccess: (result: { summary: string; tags: string[] }) => void;
  /** Après chaque relance (succès ou échec) : relire la liste. */
  onSettled?: () => void;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const exhausted = isAiReadingExhausted("error", retryCount);

  async function relaunch() {
    setRunning(true);
    setError("");
    try {
      const result = await relaunchDocumentAiReading(societyId, documentId);
      if (result.success && result.data) {
        toast.success("Lecture terminée");
        onSuccess(result.data);
      } else {
        setError(result.error ?? "La lecture a échoué");
      }
    } catch {
      setError("La relance n'a pas pu être envoyée. Rechargez la page puis réessayez.");
    } finally {
      setRunning(false);
      onSettled?.();
    }
  }

  return (
    <div
      className={
        exhausted
          ? "space-y-2 rounded-md border border-danger-border bg-danger-soft p-3"
          : "space-y-2 rounded-md border border-warning-border bg-warning-soft p-3"
      }
    >
      <p className={`flex gap-1.5 text-sm ${exhausted ? "text-danger" : "text-warning"}`}>
        <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        {aiReadingErrorLabel(retryCount)}
      </p>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <Button size="sm" variant="outline" onClick={relaunch} disabled={running} className="gap-1.5">
        {running ? (
          <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
        )}
        {running ? "Lecture en cours…" : "Relancer la lecture"}
      </Button>
    </div>
  );
}
