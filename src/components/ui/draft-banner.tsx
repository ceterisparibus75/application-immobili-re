"use client";

import { FileWarning, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDistanceToNow } from "date-fns";
import { fr } from "date-fns/locale";

interface DraftBannerProps {
  /** Date d'enregistrement du brouillon trouvé. */
  savedAt: Date | string | null;
  onRestore: () => void;
  onDiscard: () => void;
}

/**
 * Bandeau affiché quand un brouillon non enregistré existe pour le formulaire
 * (voir `useFormDraft`, src/hooks/use-auto-save.ts).
 */
export function DraftBanner({ savedAt, onRestore, onDiscard }: DraftBannerProps) {
  const date = savedAt ? new Date(savedAt) : null;
  return (
    <div
      role="status"
      className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-800/40 dark:bg-amber-950/20 sm:flex-row sm:items-center"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <FileWarning className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-sm font-medium text-amber-800 dark:text-amber-200">
            Un brouillon non enregistré a été trouvé
          </p>
          {date && !Number.isNaN(date.getTime()) && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Saisi {formatDistanceToNow(date, { addSuffix: true, locale: fr })}, conservé sur cet appareil.
            </p>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" size="sm" onClick={onRestore}>
          <RotateCcw className="h-3.5 w-3.5" />
          Reprendre le brouillon
        </Button>
        <Button type="button" variant="ghost" size="sm" className="text-amber-800 dark:text-amber-200" onClick={onDiscard}>
          <X className="h-3.5 w-3.5" />
          Ignorer
        </Button>
      </div>
    </div>
  );
}
