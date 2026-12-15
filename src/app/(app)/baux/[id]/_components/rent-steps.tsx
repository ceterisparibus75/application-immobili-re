"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Plus,
  Loader2,
  Trash2,
  Pencil,
  Save,
  X,
  CalendarDays,
  AlertTriangle,
} from "lucide-react";
import { createRentSteps, deleteRentStep, updateRentStep } from "@/actions/lease";
import { useRouter } from "next/navigation";
import { checkNumberFields, numberOr, numberOrNull, type NumberFieldRule } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";

interface RentStepData {
  id: string;
  label: string;
  startDate: string;
  endDate: string | null;
  rentHT: number;
  chargesHT: number | null;
  position: number;
}

interface RentStepsProps {
  leaseId: string;
  societyId: string;
  steps: RentStepData[];
  isActive: boolean;
  leaseStartDate: string;
  leaseEndDate: string | null;
}

function fmt(n: number) {
  return n.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

interface StepFormData {
  label: string;
  startDate: string;
  endDate: string;
  rentHT: string;
  chargesHT: string;
}

const emptyStep: StepFormData = {
  label: "",
  startDate: "",
  endDate: "",
  rentHT: "",
  chargesHT: "",
};

export function RentSteps({
  leaseId,
  societyId,
  steps,
  isActive,
  leaseStartDate,
  leaseEndDate,
}: RentStepsProps) {
  const router = useRouter();
  const [showForm, setShowForm] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<StepFormData>(emptyStep);
  const [newSteps, setNewSteps] = useState<StepFormData[]>([
    { ...emptyStep },
  ]);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Déterminer quel palier est actif aujourd'hui
  const today = new Date();
  const activeStepId = steps.find((s) => {
    const start = new Date(s.startDate);
    const end = s.endDate ? new Date(s.endDate) : null;
    return start <= today && (!end || end >= today);
  })?.id;

  // Détecter les problèmes de périodes
  const periodWarnings: string[] = [];
  if (steps.length > 0) {
    const sorted = [...steps].sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());
    const leaseStartD = new Date(leaseStartDate);
    const leaseEndD = leaseEndDate ? new Date(leaseEndDate) : null;

    // Vérifier que le premier palier commence avec le bail
    const firstStep = sorted[0];
    const firstStart = new Date(firstStep.startDate);
    if (firstStart > leaseStartD) {
      const gap = Math.round((firstStart.getTime() - leaseStartD.getTime()) / (1000 * 60 * 60 * 24));
      periodWarnings.push(`Trou de ${gap} jour${gap > 1 ? "s" : ""} entre le début du bail et le premier palier`);
    }

    for (let i = 0; i < sorted.length; i++) {
      const s = sorted[i];
      const sStart = new Date(s.startDate);
      const sEnd = s.endDate ? new Date(s.endDate) : null;

      // Date de fin avant date de début
      if (sEnd && sEnd <= sStart) {
        periodWarnings.push(`"${s.label}" : date de fin antérieure à la date de début`);
      }

      // Palier hors période du bail
      if (sStart < leaseStartD) {
        periodWarnings.push(`"${s.label}" commence avant le début du bail`);
      }
      if (leaseEndD && sEnd && sEnd > leaseEndD) {
        periodWarnings.push(`"${s.label}" se termine après la fin du bail`);
      }

      // Chevauchement / trou avec le palier suivant
      if (i < sorted.length - 1) {
        const next = sorted[i + 1];
        const nextStart = new Date(next.startDate);

        if (sEnd && sEnd >= nextStart) {
          periodWarnings.push(`"${s.label}" et "${next.label}" se chevauchent`);
        } else if (sEnd) {
          const nextDay = new Date(sEnd);
          nextDay.setDate(nextDay.getDate() + 1);
          if (nextStart > nextDay) {
            const gap = Math.round((nextStart.getTime() - nextDay.getTime()) / (1000 * 60 * 60 * 24));
            periodWarnings.push(`Trou de ${gap + 1} jour${gap + 1 > 1 ? "s" : ""} entre "${s.label}" et "${next.label}"`);
          }
        } else if (!sEnd) {
          periodWarnings.push(`"${s.label}" n'a pas de date de fin mais un palier suivant existe`);
        }
      }
    }
  }

  // Dates min/max pour contraindre les formulaires
  const leaseStartISO = leaseStartDate.split("T")[0];
  const leaseEndISO = leaseEndDate?.split("T")[0] ?? "";

  function addNewStepRow() {
    setNewSteps([...newSteps, { ...emptyStep }]);
  }

  function removeNewStepRow(index: number) {
    if (newSteps.length <= 1) return;
    setNewSteps(newSteps.filter((_, i) => i !== index));
  }

  function updateNewStep(index: number, field: keyof StepFormData, value: string) {
    const updated = [...newSteps];
    updated[index] = { ...updated[index], [field]: value };
    setNewSteps(updated);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setErrorField(null);

    // Montants saisis en texte (virgule acceptée) : contrôlés et convertis à l'envoi.
    const multiple = newSteps.length > 1;
    const rules: NumberFieldRule[] = newSteps.flatMap((s, i) => {
      const suffix = multiple ? ` (palier ${i + 1})` : "";
      return [
        { id: `new-step-${i}-rentHT`, label: `Loyer HT${suffix}`, value: s.rentHT, required: true, min: 0 },
        { id: `new-step-${i}-chargesHT`, label: `Charges HT${suffix}`, value: s.chargesHT, min: 0 },
      ];
    });
    const numberError = checkNumberFields(rules);
    if (numberError) {
      setError(numberError.message);
      setErrorField(numberError.id);
      return;
    }
    setIsLoading(true);

    const stepsData = newSteps.map((s) => ({
      label: s.label,
      startDate: s.startDate,
      endDate: s.endDate || null,
      rentHT: numberOr(s.rentHT, 0),
      chargesHT: numberOrNull(s.chargesHT),
    }));

    // Combiner les paliers existants avec les nouveaux
    const allSteps = [
      ...steps.map((s) => ({
        label: s.label,
        startDate: s.startDate.split("T")[0],
        endDate: s.endDate?.split("T")[0] ?? null,
        rentHT: s.rentHT,
        chargesHT: s.chargesHT,
      })),
      ...stepsData,
    ];

    const result = await createRentSteps(societyId, {
      leaseId,
      steps: allSteps,
    });

    if (!result.success) {
      setError(result.error ?? "Erreur");
    } else {
      setShowForm(false);
      setNewSteps([{ ...emptyStep }]);
      router.refresh();
    }
    setIsLoading(false);
  }

  async function handleUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!editingId) return;
    setError("");
    setErrorField(null);
    const numberError = checkNumberFields([
      { id: "edit-step-rentHT", label: "Loyer HT", value: editForm.rentHT, required: true, min: 0 },
      { id: "edit-step-chargesHT", label: "Charges HT", value: editForm.chargesHT, min: 0 },
    ]);
    if (numberError) {
      setError(numberError.message);
      setErrorField(numberError.id);
      return;
    }
    setIsLoading(true);

    const result = await updateRentStep(societyId, {
      id: editingId,
      label: editForm.label,
      startDate: editForm.startDate,
      endDate: editForm.endDate || null,
      rentHT: numberOr(editForm.rentHT, 0),
      chargesHT: numberOrNull(editForm.chargesHT),
    });

    if (!result.success) {
      setError(result.error ?? "Erreur");
    } else {
      setEditingId(null);
      router.refresh();
    }
    setIsLoading(false);
  }

  async function handleDelete(stepId: string) {
    setDeletingId(stepId);
    const result = await deleteRentStep(societyId, stepId);
    if (!result.success) {
      setError(result.error ?? "Erreur");
    } else {
      router.refresh();
    }
    setDeletingId(null);
  }

  function startEdit(step: RentStepData) {
    setEditingId(step.id);
    setEditForm({
      label: step.label,
      startDate: step.startDate.split("T")[0],
      endDate: step.endDate?.split("T")[0] ?? "",
      rentHT: String(step.rentHT),
      chargesHT: step.chargesHT != null ? String(step.chargesHT) : "",
    });
  }

  return (
    <div className="space-y-4">
      {error && (
        <div id="rent-steps-error" ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">{error}</div>
      )}

      {periodWarnings.length > 0 && (
        <div className="rounded-md bg-warning-soft border border-warning-border p-3 text-sm text-warning">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-medium mb-1">Problèmes de périodes détectés</p>
              <ul className="list-disc list-inside space-y-0.5 text-xs">
                {periodWarnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          </div>
        </div>
      )}

      {steps.length === 0 && !showForm && (
        <div className="text-center py-6">
          <CalendarDays className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
          <p className="text-sm text-muted-foreground mb-3">
            Aucun palier de loyer défini. Le loyer de base s&apos;applique sur toute la durée du bail.
          </p>
          {isActive && (
            <Button size="sm" onClick={() => setShowForm(true)}>
              <Plus className="h-4 w-4" />
              Définir des paliers
            </Button>
          )}
        </div>
      )}

      {/* Liste des paliers existants */}
      {steps.length > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/30">
                  <th className="text-left py-2 px-3 font-medium text-muted-foreground">Palier</th>
                  <th className="text-left py-2 px-3 font-medium text-muted-foreground">Période</th>
                  <th className="text-right py-2 px-3 font-medium text-muted-foreground">Loyer HT</th>
                  <th className="text-right py-2 px-3 font-medium text-muted-foreground">Charges HT</th>
                  {isActive && <th className="w-20" />}
                </tr>
              </thead>
              <tbody>
                {steps.map((step) => {
                  if (editingId === step.id) {
                    return (
                      <tr key={step.id} className="border-b bg-muted/10">
                        <td colSpan={isActive ? 5 : 4} className="p-3">
                          <form onSubmit={handleUpdate} className="space-y-3">
                            <div className="grid gap-3 sm:grid-cols-5">
                              <div className="space-y-1">
                                <Label className="text-xs">Libellé</Label>
                                <Input
                                  value={editForm.label}
                                  onChange={(e) => setEditForm({ ...editForm, label: e.target.value })}
                                  required
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-xs">Début</Label>
                                <Input
                                  type="date"
                                  value={editForm.startDate}
                                  onChange={(e) => setEditForm({ ...editForm, startDate: e.target.value })}
                                  min={leaseStartISO}
                                  max={leaseEndISO || undefined}
                                  required
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-xs">Fin</Label>
                                <Input
                                  type="date"
                                  value={editForm.endDate}
                                  onChange={(e) => setEditForm({ ...editForm, endDate: e.target.value })}
                                  min={editForm.startDate || leaseStartISO}
                                  max={leaseEndISO || undefined}
                                />
                              </div>
                              <div className="space-y-1">
                                <Label htmlFor="edit-step-rentHT" className="text-xs">Loyer HT</Label>
                                <Input
                                  id="edit-step-rentHT"
                                  type="text"
                                  inputMode="decimal"
                                  autoComplete="off"
                                  aria-invalid={errorField === "edit-step-rentHT" || undefined}
                                  aria-describedby={errorField === "edit-step-rentHT" ? "rent-steps-error" : undefined}
                                  value={editForm.rentHT}
                                  onChange={(e) => setEditForm({ ...editForm, rentHT: e.target.value })}
                                  required
                                />
                              </div>
                              <div className="space-y-1">
                                <Label htmlFor="edit-step-chargesHT" className="text-xs">Charges HT</Label>
                                <Input
                                  id="edit-step-chargesHT"
                                  type="text"
                                  inputMode="decimal"
                                  autoComplete="off"
                                  aria-invalid={errorField === "edit-step-chargesHT" || undefined}
                                  aria-describedby={errorField === "edit-step-chargesHT" ? "rent-steps-error" : undefined}
                                  value={editForm.chargesHT}
                                  onChange={(e) => setEditForm({ ...editForm, chargesHT: e.target.value })}
                                />
                              </div>
                            </div>
                            <div className="flex justify-end gap-2">
                              <Button type="button" variant="ghost" size="sm" onClick={() => setEditingId(null)}>
                                <X className="h-3.5 w-3.5" /> Annuler
                              </Button>
                              <Button type="submit" size="sm" disabled={isLoading}>
                                {isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                                Enregistrer
                              </Button>
                            </div>
                          </form>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr key={step.id} className={`border-b last:border-0 hover:bg-muted/20 ${activeStepId === step.id ? "bg-primary/5" : ""}`}>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{step.label}</span>
                          {activeStepId === step.id && (
                            <Badge variant="default" className="text-xs">Actif</Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-muted-foreground">
                        {fmtDate(step.startDate)}
                        {step.endDate ? ` — ${fmtDate(step.endDate)}` : " — …"}
                      </td>
                      <td className="py-2.5 px-3 text-right font-medium tabular-nums">
                        {fmt(step.rentHT)}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-muted-foreground">
                        {step.chargesHT != null ? fmt(step.chargesHT) : "—"}
                      </td>
                      {isActive && (
                        <td className="py-2.5 px-1 flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() => startEdit(step)}
                            aria-label="Modifier le palier"
                          >
                            <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() => handleDelete(step.id)}
                            disabled={deletingId === step.id}
                            aria-label="Supprimer le palier"
                          >
                            {deletingId === step.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                            )}
                          </Button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {isActive && !showForm && (
            <div className="flex justify-end">
              <Button size="sm" variant="outline" onClick={() => setShowForm(true)}>
                <Plus className="h-4 w-4" />
                Ajouter un palier
              </Button>
            </div>
          )}
        </>
      )}

      {/* Formulaire d'ajout de nouveaux paliers */}
      {showForm && (
        <form onSubmit={handleCreate} className="rounded-md border p-4 space-y-4 bg-muted/30">
          <p className="text-sm font-semibold">Ajouter des paliers de loyer</p>
          <p className="text-xs text-muted-foreground">
            Définissez des montants de loyer différents selon les périodes (franchise, loyer progressif, etc.)
          </p>

          {newSteps.map((step, index) => (
            <div key={index} className="grid gap-3 sm:grid-cols-6 items-end">
              <div className="space-y-1">
                <Label className="text-xs">Libellé *</Label>
                <Input
                  value={step.label}
                  onChange={(e) => updateNewStep(index, "label", e.target.value)}
                  placeholder={index === 0 ? "Franchise" : `Palier ${index + 1}`}
                  required
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Début *</Label>
                <Input
                  type="date"
                  value={step.startDate}
                  onChange={(e) => updateNewStep(index, "startDate", e.target.value)}
                  min={leaseStartISO}
                  max={leaseEndISO || undefined}
                  required
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Fin</Label>
                <Input
                  type="date"
                  value={step.endDate}
                  onChange={(e) => updateNewStep(index, "endDate", e.target.value)}
                  min={step.startDate || leaseStartISO}
                  max={leaseEndISO || undefined}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`new-step-${index}-rentHT`} className="text-xs">Loyer HT (€) *</Label>
                <Input
                  id={`new-step-${index}-rentHT`}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === `new-step-${index}-rentHT` || undefined}
                  aria-describedby={errorField === `new-step-${index}-rentHT` ? "rent-steps-error" : undefined}
                  value={step.rentHT}
                  onChange={(e) => updateNewStep(index, "rentHT", e.target.value)}
                  placeholder="0"
                  required
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`new-step-${index}-chargesHT`} className="text-xs">Charges HT (€)</Label>
                <Input
                  id={`new-step-${index}-chargesHT`}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === `new-step-${index}-chargesHT` || undefined}
                  aria-describedby={errorField === `new-step-${index}-chargesHT` ? "rent-steps-error" : undefined}
                  value={step.chargesHT}
                  onChange={(e) => updateNewStep(index, "chargesHT", e.target.value)}
                  placeholder="0"
                />
              </div>
              <div>
                {newSteps.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9"
                    onClick={() => removeNewStepRow(index)}
                    aria-label="Retirer cette ligne"
                  >
                    <Trash2 className="h-4 w-4 text-muted-foreground" />
                  </Button>
                )}
              </div>
            </div>
          ))}

          <Button type="button" variant="outline" size="sm" onClick={addNewStepRow}>
            <Plus className="h-4 w-4" />
            Ajouter une ligne
          </Button>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setShowForm(false);
                setNewSteps([{ ...emptyStep }]);
                setError("");
              }}
            >
              Annuler
            </Button>
            <Button type="submit" disabled={isLoading}>
              {isLoading ? (
                <><Loader2 className="h-4 w-4 animate-spin" /> Enregistrement…</>
              ) : (
                "Enregistrer les paliers"
              )}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
