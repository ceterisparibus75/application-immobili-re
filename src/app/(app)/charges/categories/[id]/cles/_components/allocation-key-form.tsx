"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { setAllocationKey } from "@/actions/allocation-key";
import type { AllocationKeyData } from "@/actions/allocation-key";
import { Loader2, Save, RotateCcw, AlertCircle, Scale } from "lucide-react";
import { toast } from "sonner";
import { checkNumberFields, numberOr } from "@/lib/number-input";
import { ALLOCATION_KEY_TOLERANCE, normalizePercentages } from "@/lib/charge-allocation";

const pct = (value: number) => value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface AllocationKeyFormProps {
  societyId: string;
  categoryId: string;
  categoryName: string;
  initialData: AllocationKeyData;
}

export function AllocationKeyForm({
  societyId,
  categoryId,
  categoryName,
  initialData,
}: AllocationKeyFormProps) {
  const [entries, setEntries] = useState(
    initialData.entries.map((e) => ({ ...e, percentageStr: String(e.percentage) }))
  );
  const [loading, setLoading] = useState(false);
  // Erreur de saisie (champ fautif + message), contrôlée à l'enregistrement seulement.
  const [fieldError, setFieldError] = useState<{ id: string; message: string } | null>(null);

  // A95 (17/12/2026) : somme exigée à 100 % ± 0,01 point (même règle que le serveur).
  const total = Math.round(entries.reduce((s, e) => s + numberOr(e.percentageStr, 0), 0) * 1e6) / 1e6;
  const gap = Math.round((total - 100) * 1e6) / 1e6;
  const isValid = Math.abs(gap) <= ALLOCATION_KEY_TOLERANCE;
  const newLots = entries.filter((e) => e.isNew);

  function normalize() {
    const normalized = normalizePercentages(entries.map((e) => numberOr(e.percentageStr, 0)));
    setEntries((prev) => prev.map((e, i) => ({ ...e, percentageStr: String(normalized[i] ?? 0) })));
  }

  function setPercentage(lotId: string, value: string) {
    setEntries((prev) =>
      prev.map((e) => (e.lotId === lotId ? { ...e, percentageStr: value } : e))
    );
  }

  function distributeEqually() {
    const pct = Math.round((100 / entries.length) * 100) / 100;
    const remainder = 100 - pct * (entries.length - 1);
    setEntries((prev) =>
      prev.map((e, i) => ({
        ...e,
        percentageStr: String(i === prev.length - 1 ? Math.round(remainder * 100) / 100 : pct),
      }))
    );
  }

  async function handleSave() {
    // Parts saisies en texte (virgule acceptée) : contrôlées et converties ici.
    const err = checkNumberFields(
      entries.map((e) => ({
        id: `allocation-${e.lotId}`,
        label: `Part du lot ${e.lotNumber}`,
        value: e.percentageStr,
        min: 0,
        max: 100,
      }))
    );
    setFieldError(err);
    if (err) return;
    setLoading(true);
    try {
      const result = await setAllocationKey(societyId, {
        categoryId,
        entries: entries.map((e) => ({
          lotId: e.lotId,
          percentage: numberOr(e.percentageStr, 0),
        })),
      });
      if (result.success) {
        toast.success("Clé de répartition enregistrée");
      } else {
        toast.error(result.error ?? "Erreur lors de l'enregistrement");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          Catégorie : <strong>{categoryName}</strong>
        </p>
        <Button variant="ghost" size="sm" onClick={distributeEqually} type="button">
          <RotateCcw className="h-3.5 w-3.5 mr-1" />
          Répartition égale
        </Button>
      </div>

      {newLots.length > 0 && (
        <div role="status" className="flex items-start gap-2 rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-sm">
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            {newLots.length > 1
              ? `${newLots.length} lots ont été ajoutés à l'immeuble depuis l'enregistrement de cette clé`
              : "Un lot a été ajouté à l'immeuble depuis l'enregistrement de cette clé"}{" "}
            ({newLots.map((e) => `lot ${e.lotNumber}`).join(", ")}) : il{newLots.length > 1 ? "s ne reçoivent" : " ne reçoit"} aucune part tant que la clé n&apos;est pas mise à jour.
          </span>
        </div>
      )}

      <div className="rounded-lg border divide-y">
        <div className="grid grid-cols-[1fr_auto_auto] gap-4 px-4 py-2 bg-muted/50 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
          <span>Lot</span>
          <span className="w-20 text-right">Surface (m2)</span>
          <span className="w-24 text-right">Part (%)</span>
        </div>
        {entries.map((entry) => (
          <div
            key={entry.lotId}
            className="grid grid-cols-[1fr_auto_auto] gap-4 px-4 py-2 items-center"
          >
            <span className="text-sm font-medium">
              Lot {entry.lotNumber}
              {entry.isNew && (
                <span className="ml-2 text-xs font-normal text-warning">Nouveau lot : à répartir</span>
              )}
            </span>
            <span className="w-20 text-right text-sm text-muted-foreground">
              {entry.lotArea} m2
            </span>
            <div className="w-24">
              <Input
                id={`allocation-${entry.lotId}`}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-label={`Part du lot ${entry.lotNumber} (%)`}
                aria-invalid={fieldError?.id === `allocation-${entry.lotId}` || undefined}
                aria-describedby={fieldError?.id === `allocation-${entry.lotId}` ? "allocation-key-error" : undefined}
                value={entry.percentageStr}
                onChange={(e) => setPercentage(entry.lotId, e.target.value)}
                className="h-8 text-right text-sm"
              />
            </div>
          </div>
        ))}
      </div>

      {fieldError && (
        <p id="allocation-key-error" role="alert" className="text-sm text-destructive">
          {fieldError.message}
        </p>
      )}

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {!isValid && (
            <div role="alert" className="flex items-center gap-1.5 text-destructive text-sm">
              <AlertCircle className="h-4 w-4" />
              Somme : {pct(total)} % · écart : {gap > 0 ? "+" : ""}{pct(gap)} point (doit être 100 %)
            </div>
          )}
          {!isValid && total > 0 && (
            <Button variant="outline" size="sm" onClick={normalize} type="button">
              <Scale className="h-3.5 w-3.5 mr-1" />
              Normaliser
            </Button>
          )}
          {isValid && (
            <span className="text-sm text-success">
              Somme : {pct(total)} %
            </span>
          )}
        </div>
        <Button onClick={handleSave} disabled={loading || !isValid}>
          {loading ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <Save className="h-4 w-4 mr-2" />
          )}
          Enregistrer
        </Button>
      </div>
    </div>
  );
}