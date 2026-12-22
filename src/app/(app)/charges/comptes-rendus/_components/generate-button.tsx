"use client";
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import { Plus, Loader2, FileBarChart2 } from "lucide-react";
import { generateAnnualChargeReport } from "@/actions/charge";
import { checkNumberField, numberOr } from "@/lib/number-input";

type Building = { id: string; name: string; city: string };

export function GenerateReportButton({ societyId, initialBuilding, initialYear }: { societyId: string; initialBuilding?: string; initialYear?: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [buildingId, setBuildingId] = useState(initialBuilding ?? "");
  const [warnings, setWarnings] = useState<string[]>([]);
  // Année saisie en texte (champ vide possible), contrôlée à la génération.
  const [year, setYear] = useState(String(initialYear ?? new Date().getFullYear() - 1));
  const [errorField, setErrorField] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void fetch("/api/buildings")
      .then((r) => r.json())
      .then((j: { data: Building[] }) => {
        if (!active) return;
        setBuildings(j.data ?? []);
        if (!j.data?.length) setError("Aucun immeuble disponible.");
        else setBuildingId(j.data.find(b => b.id === initialBuilding)?.id ?? (j.data.length === 1 ? j.data[0].id : ""));
      }).catch(() => { if (active) setError("Impossible de charger les immeubles."); });
    return () => { active = false; };
  }, [open, initialBuilding]);

  async function handleGenerate() {
    if (!buildingId) {
      setError("Sélectionner un immeuble");
      setErrorField(null);
      return;
    }
    const yearError = checkNumberField({
      id: "report-year",
      label: "Exercice (année)",
      value: year,
      required: true,
      integer: true,
      min: 2000,
      max: new Date().getFullYear(),
    });
    if (yearError) {
      setError(yearError.message);
      setErrorField(yearError.id);
      return;
    }
    setError("");
    setErrorField(null);
    setSuccess("");
    setIsLoading(true);
    try {
      const result = await generateAnnualChargeReport(societyId, buildingId, numberOr(year, 0));
      if (result.success && result.data) {
        setWarnings(result.data.warnings ?? []);
        setSuccess(result.data.created === 0 ? "Aucun brouillon mis à jour." : `${result.data.created} décompte(s) préparé(s).`);
        router.refresh();
      } else {
        setError(result.error ?? "Erreur inconnue");
      }
    } catch {
      setError("Connexion interrompue. Vérifiez les décomptes avant de relancer le calcul.");
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (isLoading) return;
        setOpen(o);
        if (!o) {
          setError("");
          setSuccess("");
          setWarnings([]);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Plus className="h-4 w-4" />
          Calculer les décomptes
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileBarChart2 className="h-5 w-5" />
            Préparer les décomptes annuels
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <p className="text-sm text-muted-foreground">
            Le calcul remplace les brouillons de cet immeuble et conserve les décomptes finalisés. Aucun envoi ni aucune facture à cette étape.
          </p>
          {error && (
            <div id="report-error" role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</div>
          )}
          {success && (
            <div className="rounded-md bg-success-soft p-3 text-sm text-success">
              {success}
            </div>
          )}
          <div className="space-y-2">
            {warnings.length > 0 && <ul className="max-h-32 overflow-auto text-sm text-warning">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
            <Label htmlFor="report-building">Immeuble</Label>
            <select
              id="report-building" disabled={isLoading || !!success}
              value={buildingId}
              onChange={(e) => setBuildingId(e.target.value)}
              className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">Sélectionner...</option>
              {buildings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} — {b.city}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="report-year">Exercice (année)</Label>
            <Input
              id="report-year"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              disabled={isLoading || !!success}
              value={year}
              onChange={(e) => setYear(e.target.value)}
              aria-invalid={errorField === "report-year" || undefined}
              aria-describedby={errorField === "report-year" ? "report-error" : undefined}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={isLoading} onClick={() => setOpen(false)}>
            Fermer
          </Button>
          {success ? <Button onClick={() => {
            setOpen(false);
            setSuccess("");
            setWarnings([]);
            router.push(`/charges/comptes-rendus?buildingId=${encodeURIComponent(buildingId)}&year=${Number(year)}`);
          }}>Voir les décomptes</Button> : <Button onClick={handleGenerate} disabled={isLoading || !buildings.some(b => b.id === buildingId)}>
            {isLoading ? (
              <><Loader2 className="h-4 w-4 animate-spin" />Calcul en cours...</>
            ) : (
              "Générer"
            )}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
