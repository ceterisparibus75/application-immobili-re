"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { duplicateDialog } from "@/components/charge-duplicate-dialog";
import { createCharge } from "@/actions/charge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ArrowLeft, Loader2, FileUp, Sparkles, CheckCircle2, X } from "lucide-react";
import Link from "next/link";
import { classify } from "@/lib/charge-control";
import { useSociety } from "@/providers/society-provider";
import { checkNumberField, numberOr } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import { cn } from "@/lib/utils";

type BuildingOption = { id: string; name: string; city: string };
type CategoryOption = { id: string; name: string; nature: string };

import { invoiceSchema } from "@/lib/charge-import";
import { importChargeInvoice } from "@/actions/charge-import";
import { chargeFingerprint, stageChargeOriginal, analyzeChargePdf, type ParsedCharge } from "@/lib/analyze-charge-pdf";

export default function NouvelleChargePage() {
  const router = useRouter();
  const confirm = useConfirm();
  const { activeSociety } = useSociety();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  // Champ fautif (attribut id) quand l'erreur lui est attribuable : aria-invalid.
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);
  const [buildings, setBuildings] = useState<BuildingOption[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [selectedBuildingId, setSelectedBuildingId] = useState(
    () => typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("buildingId") ?? "" : ""
  );

  // PDF AI pre-fill
  const [original, setOriginal] = useState<File | null>(null);
  const [pdfAnalyzing, setPdfAnalyzing] = useState(false);
  const [pdfError, setPdfError] = useState("");
  const [pdfFileName, setPdfFileName] = useState("");
  const [aiPrefilled, setAiPrefilled] = useState(false);

  // Form values (controlled to support AI pre-fill)
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [isPaid, setIsPaid] = useState(false);

  useEffect(() => {
    async function fetchBuildings() {
      const res = await fetch("/api/buildings");
      if (res.ok) {
        const json = await res.json() as { data: BuildingOption[] };
        setBuildings(json.data);
      }
    }
    void fetchBuildings();
  }, []);

  useEffect(() => {
    if (!selectedBuildingId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCategories([]);
      setCategoryId("");
      return;
    }
    async function fetchCategories() {
      const res = await fetch(`/api/charge-categories?buildingId=${selectedBuildingId}`);
      if (res.ok) {
        const json = await res.json() as { data: CategoryOption[] };
        setCategories(json.data);
      }
    }
    void fetchCategories();
  }, [selectedBuildingId]);

  async function handlePdfUpload(file: File) {
    setPdfAnalyzing(true);
    setPdfError("");
    setAiPrefilled(false);
    setOriginal(file);
    setPdfFileName(file.name);

    try {
      applyParsedData(await analyzeChargePdf(file));
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : "Erreur lors de l'analyse");
    } finally {
      setPdfAnalyzing(false);
    }
  }

  function applyParsedData(data: ParsedCharge) {
    if (data.error) {
      setPdfError(data.error);
      return;
    }
    if (classify(data.description??"")==="previous" || data.lines?.some(l => classify(l.description??"",l.kind)==="previous") || (data.lines?.length ?? 0) > 1) {
      setPdfError("Plusieurs postes ou un report détectés. Utilisez l’import ventilé pour séparer les périodes et exclure les reports.");
      setAmount("");
      return;
    }
    if (data.description) setDescription(data.description);
    if (data.amount != null) setAmount(String(data.amount));
    if (data.date) setDate(data.date);
    if (data.periodStart) setPeriodStart(data.periodStart);
    if (data.periodEnd) setPeriodEnd(data.periodEnd);
    if (data.supplierName) setSupplierName(data.supplierName);
    setAiPrefilled(true);
  }

  async function handleSubmit(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeSociety) {
      setError("Aucune société sélectionnée");
      return;
    }

    setError("");
    setErrorField(null);

    // Montant saisi en texte (virgule acceptée) : contrôlé et converti à l'envoi.
    const amountError = checkNumberField({ id: "amount", label: "Montant TTC", value: amount, required: true, min: 0 });
    if (amountError) {
      setError(amountError.message);
      setErrorField(amountError.id);
      return;
    }
    setIsLoading(true);

    if (original) {
      try {
        const input = {
          fingerprint: await chargeFingerprint(original), supplier: supplierName, reference: "",
          total: amount, date, periodStart, periodEnd, paid: isPaid,
          lines: [{ buildingId: selectedBuildingId, categoryId, description, amount }],
        };
        const checked = invoiceSchema.safeParse(input);
        if (!checked.success) {
          setError(checked.error.issues[0].message);
          return;
        }
        let result = await importChargeInvoice(activeSociety.id, input, await stageChargeOriginal(original));
        if ("duplicate" in result && result.duplicate) {
          if (!await confirm(duplicateDialog(result.duplicate))) return;
          result = await importChargeInvoice(activeSociety.id, input, await stageChargeOriginal(original), result.duplicate.token);
        }
        if (result.error) setError(result.error);
        else router.push("/charges");
      } catch {
        setError("Dépôt GED non confirmé. Vérifiez les charges avant de réessayer.");
      } finally {
        setIsLoading(false);
      }
      return;
    }
    const input = {
      buildingId: selectedBuildingId,
      categoryId,
      description,
      amount: numberOr(amount, 0),
      date,
      periodStart,
      periodEnd,
      supplierName: supplierName || null,
      isPaid,
    };
    let result = await createCharge(activeSociety.id, input);
    if (result.duplicate) {
      if (!await confirm(duplicateDialog(result.duplicate))) { setIsLoading(false); return; }
      result = await createCharge(activeSociety.id, input, result.duplicate.token);
    }

    setIsLoading(false);

    if (result.success) {
      router.push("/charges");
    } else {
      setError(result.error ?? "Erreur inconnue");
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-4">
        <Button asChild aria-label="Retour aux charges" variant="ghost" size="icon">
          <Link href="/charges">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Nouvelle charge</h1>
          <p className="text-muted-foreground">
            Enregistrer une dépense d&apos;immeuble
          </p>
        </div>
      </div>

      {/* Zone import PDF IA */}
      <Card className="border-dashed">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Sparkles className="h-4 w-4 text-primary" />
            Import intelligent par IA
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!pdfFileName && !pdfAnalyzing && (
            <div
              className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-muted-foreground/25 px-6 py-8 text-center cursor-pointer hover:border-primary/40 hover:bg-accent/30 transition-colors"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files[0];
                if (file?.type === "application/pdf") void handlePdfUpload(file);
              }}
            >
              <FileUp className="h-8 w-8 text-muted-foreground mb-2" />
              <p className="text-sm font-medium">Déposez une facture PDF</p>
              <p className="text-xs text-muted-foreground mt-1">
                L&apos;IA extrait automatiquement le montant, la date et le fournisseur
              </p>
              <Button variant="outline" size="sm" className="mt-3" type="button">
                Choisir un fichier
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handlePdfUpload(file);
                }}
              />
            </div>
          )}

          {pdfAnalyzing && (
            <div className="flex items-center gap-3 rounded-lg bg-muted/50 px-4 py-3">
              <Loader2 className="h-4 w-4 animate-spin text-primary shrink-0" />
              <div>
                <p className="text-sm font-medium">Analyse en cours…</p>
                <p className="text-xs text-muted-foreground">{pdfFileName}</p>
              </div>
            </div>
          )}

          {!pdfAnalyzing && pdfFileName && (
            <div className={cn(
              "flex items-center gap-3 rounded-lg px-4 py-3",
              aiPrefilled ? "bg-success-soft" : "bg-muted/50"
            )}>
              {aiPrefilled
                ? <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
                : <FileUp className="h-4 w-4 text-muted-foreground shrink-0" />
              }
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{pdfFileName}</p>
                <p className="text-xs text-muted-foreground">
                  PDF conservé dans la GED à l’enregistrement. {aiPrefilled ? "Formulaire pré-rempli — vérifiez et complétez" : "Fichier chargé"}
                </p>
              </div>
              <Button aria-label="Retirer le fichier"
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0"
                type="button"
                onClick={() => {
                  setOriginal(null);
                  setPdfFileName("");
                  setAiPrefilled(false);
                  setPdfError("");
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
              >
                <X className="h-3 w-3" />
              </Button>
            </div>
          )}

          {pdfError && (
            <p className="mt-2 text-sm text-destructive">{pdfError} <Link className="underline" href="/charges/import">Importer et ventiler</Link></p>
          )}
        </CardContent>
      </Card>

      {error && (
        <div id="charge-form-error" ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Immeuble et catégorie</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="buildingId">Immeuble *</Label>
              <select
                id="buildingId"
                name="buildingId"
                value={selectedBuildingId}
                onChange={(e) => setSelectedBuildingId(e.target.value)}
                required
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">Sélectionner un immeuble...</option>
                {buildings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} — {b.city}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="categoryId">Catégorie *</Label>
              <select
                id="categoryId"
                name="categoryId"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                required
                disabled={!selectedBuildingId}
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <option value="">
                  {selectedBuildingId
                    ? categories.length === 0
                      ? "Aucune catégorie — créez-en une d'abord"
                      : "Sélectionner une catégorie..."
                    : "Sélectionnez d'abord un immeuble"}
                </option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              {selectedBuildingId && categories.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  <Link
                    href={`/charges/categories/nouvelle?buildingId=${selectedBuildingId}`}
                    className="underline"
                  >
                    Créer une catégorie de charge
                  </Link>{" "}
                  pour cet immeuble.
                </p>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Détail de la charge
              {aiPrefilled && (
                <span className="flex items-center gap-1 text-xs font-normal text-success bg-success-soft rounded-full px-2 py-0.5">
                  <Sparkles className="h-3 w-3" />
                  Pré-rempli par IA
                </span>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="description">Description *</Label>
              <Input
                id="description"
                name="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Ex: Contrat d'entretien ascenseur"
                required
              />
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="amount">Montant TTC (€) *</Label>
                <Input
                  id="amount"
                  name="amount"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-invalid={errorField === "amount" || undefined}
                  aria-describedby={errorField === "amount" ? "charge-form-error" : undefined}
                  placeholder="0,00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="supplierName">Fournisseur{original && " *"}</Label>
                <Input
                  id="supplierName"
                  name="supplierName"
                  required={!!original}
                  placeholder="Nom du prestataire"
                  value={supplierName}
                  onChange={(e) => setSupplierName(e.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="date">Date de la dépense *</Label>
                <Input
                  id="date"
                  name="date"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="periodStart">Début de période *</Label>
                <Input
                  id="periodStart"
                  name="periodStart"
                  type="date"
                  value={periodStart}
                  onChange={(e) => setPeriodStart(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="periodEnd">Fin de période *</Label>
                <Input
                  id="periodEnd"
                  name="periodEnd"
                  type="date"
                  value={periodEnd}
                  onChange={(e) => setPeriodEnd(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="isPaid"
                name="isPaid"
                checked={isPaid}
                onChange={(e) => setIsPaid(e.target.checked)}
                className="h-4 w-4 rounded border-input"
              />
              <Label htmlFor="isPaid">Dépense réglée</Label>
            </div>
          </CardContent>
        </Card>

        <div className="flex justify-end gap-3">
          <Button asChild variant="outline">
            <Link href="/charges">
              Annuler
            </Link>
          </Button>
          <Button type="submit" disabled={isLoading || pdfAnalyzing}>
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Enregistrement...
              </>
            ) : (
              "Enregistrer la charge"
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
