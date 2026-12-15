"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { IndexationSpecialClauseFields } from "@/components/revisions/indexation-clause-fields";
import { INDEXATION_CAP_FIELD_ID, INDEXATION_FLOOR_FIELD_ID } from "@/lib/indexation-clause-input";
import type { IndexationRegimeValue } from "@/validations/lease";

/** Vrai si le champ fautif signalé à l'envoi est le plancher ou le plafond. */
export function isIndexationBoundsField(fieldId: string | null | undefined): boolean {
  return fieldId === INDEXATION_FLOOR_FIELD_ID || fieldId === INDEXATION_CAP_FIELD_ID;
}

/**
 * Bloc replié « Plancher et plafond (facultatif) » du bail rapide (décision du
 * 15/12/2026) : mêmes champs que le bail complet (`IndexationSpecialClauseFields`,
 * hausse uniquement, plancher, plafond), fermé à l'arrivée. Quand l'envoi est
 * refusé à cause du plancher ou du plafond (`errorField`), le bloc s'ouvre et le
 * focus va au champ fautif. `focusRequest` change à chaque envoi refusé, pour
 * refaire l'ouverture et le focus même si le champ fautif est le même.
 */
export function IndexationBoundsDisclosure({
  regime,
  upOnly,
  onUpOnlyChange,
  floorPct,
  onFloorPctChange,
  capPct,
  onCapPctChange,
  errorField,
  focusRequest,
}: {
  regime: IndexationRegimeValue | null;
  upOnly: boolean;
  onUpOnlyChange: (value: boolean) => void;
  floorPct: string;
  onFloorPctChange: (value: string) => void;
  capPct: string;
  onCapPctChange: (value: string) => void;
  errorField: string | null;
  focusRequest: number;
}) {
  const [open, setOpen] = useState(false);
  const detailsRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (!isIndexationBoundsField(errorField) || !errorField) return;
    if (detailsRef.current) detailsRef.current.open = true;
    setOpen(true);
    // Après les effets du formulaire (dont `useScrollToError`, qui place le focus
    // sur le bloc d'erreur) : le focus finit sur le champ fautif.
    const timer = setTimeout(() => {
      const field = document.getElementById(errorField);
      if (field) {
        field.focus({ preventScroll: true });
        field.scrollIntoView?.({ behavior: "smooth", block: "center" });
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [errorField, focusRequest]);

  return (
    <details
      ref={detailsRef}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="group rounded-md border"
    >
      <summary className="flex cursor-pointer select-none list-none items-center gap-2 px-3 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 transition-transform group-open:rotate-90" />
        Plancher et plafond (facultatif)
      </summary>
      <div className="px-3 pb-3">
        <IndexationSpecialClauseFields
          regime={regime}
          upOnly={upOnly}
          onUpOnlyChange={onUpOnlyChange}
          floorPct={floorPct}
          onFloorPctChange={onFloorPctChange}
          capPct={capPct}
          onCapPctChange={onCapPctChange}
        />
      </div>
    </details>
  );
}
