"use client";

import { Neighbors, SourceReview } from "@/components/baux/review-entry";
import { incompatibleCategory } from "@/lib/document-classification";
import { useState, useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Upload,
  FileText,
  FileSpreadsheet,
  CheckCircle2,
  Building2,
  Users,
  ScrollText,
  Loader2,
  ArrowLeft,
  ArrowRight,
  AlertCircle,
  Bot,
  ExternalLink,
} from "lucide-react";
import { useSociety } from "@/providers/society-provider";
import { importFromPdf, type ImportResult } from "@/actions/import";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { withEndOfPeriodConfirmation } from "@/lib/end-of-period-confirm";
import { AiConfirmDialog } from "@/components/ai-confirm-dialog";
import { getBuildings } from "@/actions/building";
import { getActiveTenants } from "@/actions/tenant-queries";
import { getLots } from "@/actions/lot";
import { cn } from "@/lib/utils";
import {
  type BuildingOption,
  type TenantOption,
  type LotOption,
  type ReviewForm,
  type ImmeubleForm,
  type LotForm,
  type LocataireForm,
  type BailForm,
  FREQ_PERIOD_LABELS,
} from "./_components/import-types";
import { emptyReview, aiToForm, tenantLabel, buildImportInput } from "./_components/import-helpers";
import { archiveImportedLeasePdf } from "./_components/import-archive";

type ArchiveState =
  | { status: "none" }
  | { status: "pending" }
  | { status: "ok" }
  | { status: "failed"; error: string };
import {
  SectionImmeuble,
  SectionLot,
  SectionLocataire,
  SectionBail,
  type AgencyOption,
} from "./_components/import-sections";
import { checkNumberFields, numberOr } from "@/lib/number-input";

export default function ImportPage() {
  const { activeSociety, isLoading } = useSociety();
  if (isLoading || !activeSociety) return <p role="status">Vérification de la société…</p>;
  return <SocietyImport key={activeSociety.id} societyId={activeSociety.id} />;
}

function SocietyImport({ societyId }: { societyId: string }) {
  const confirmEndOfPeriod = useConfirm();
  const router = useRouter();

  const [step, setStep] = useState<"upload" | "review" | "success">("upload");
  const [isPending, startTransition] = useTransition();
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState("");
  const [importError, setImportError] = useState("");

  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const [original,remember]=useState<BailForm>();
  const [form, setForm] = useState<ReviewForm>(emptyReview());
  const [buildings, setBuildings] = useState<BuildingOption[]>([]);
  const [tenants, setTenants] = useState<TenantOption[]>([]);
  const [useExistingBuilding, setUseExistingBuilding] = useState(false);
  const [existingBuildingId, setExistingBuildingId] = useState("");
  const [useExistingLot, setUseExistingLot] = useState(false);
  const [existingLotId, setExistingLotId] = useState("");
  const [lots, setLots] = useState<LotOption[]>([]);
  const [useExistingTenant, setUseExistingTenant] = useState(false);
  const [existingTenantId, setExistingTenantId] = useState("");

  const [agencies, setAgencies] = useState<AgencyOption[]>([]);

  const [result, setResult] = useState<ImportResult | null>(null);
  // A209 : état de l'archivage du PDF, distinct de la création du bail.
  const [archive, setArchive] = useState<ArchiveState>({ status: "none" });
  const [isRetryingArchive, setIsRetryingArchive] = useState(false);
  const retryFileRef = useRef<HTMLInputElement>(null);

  /** Dépose à nouveau le seul PDF sur le bail déjà créé (aucun nouvel import). */
  async function retryArchive(selected: File | null) {
    if (!selected || !result) return;
    if (selected.type !== "application/pdf") {
      setArchive({ status: "failed", error: "Seuls les fichiers PDF sont acceptés." });
      return;
    }
    setIsRetryingArchive(true);
    const outcome = await archiveImportedLeasePdf(selected, { societyId, leaseId: result.leaseId, lotId: result.lotId });
    setArchive(outcome.ok ? { status: "ok" } : { status: "failed", error: outcome.error });
    setIsRetryingArchive(false);
  }
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Load buildings, tenants & lots
  useEffect(() => {
    if (!societyId) return;
    getBuildings(societyId).then((list) =>
      setBuildings(list.map((b) => ({ id: b.id, name: b.name, city: b.city })))
    );
    getActiveTenants(societyId).then(setTenants);
    getLots(societyId).then((list) =>
      setLots(list.map((l) => ({
        id: l.id,
        number: l.number,
        lotType: l.lotType,
        area: l.area,
        status: l.status,
        building: { id: l.building.id, name: l.building.name },
      })))
    );
    fetch("/api/contacts?type=AGENCE")
      .then((r) => r.json())
      .then((res) => setAgencies(res.data ?? []))
      .catch(() => {});
  }, [societyId]);

  // File handlers
  function handleFileSelect(selected: File | null) {
    if (!selected) return;
    if (selected.type !== "application/pdf") {
      setAnalyzeError("Seuls les fichiers PDF sont acceptés");
      return;
    }
    const issue = incompatibleCategory({ fileName: selected.name, category: "bail" });
    if (issue) {
      setFile(null);
      setAnalyzeError(issue);
      return;
    }
    setFile(selected);
    setAnalyzeError("");
  }

  async function handleAnalyze() {
    if (!file || !societyId) return;
    setIsAnalyzing(true);
    setAnalyzeError("");

    try {
      // 1. Lire le fichier et le découper en chunks de 2.5 Mo (base64 ~3.3 Mo, reste sous 4.5 Mo Vercel)
      const CHUNK_SIZE = 2.5 * 1024 * 1024;
      const arrayBuffer = await file.arrayBuffer();
      const totalChunks = Math.ceil(arrayBuffer.byteLength / CHUNK_SIZE);
      const uploadId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      let storagePath = "";

      for (let i = 0; i < totalChunks; i++) {
        const start = i * CHUNK_SIZE;
        const end = Math.min(start + CHUNK_SIZE, arrayBuffer.byteLength);
        const chunkBuffer = arrayBuffer.slice(start, end);
        const base64 = btoa(
          new Uint8Array(chunkBuffer).reduce((s, b) => s + String.fromCharCode(b), "")
        );

        const res = await fetch("/api/import/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileName: file.name,
            chunkIndex: i,
            totalChunks,
            data: base64,
            uploadId,
          }),
        });
        const text = await res.text();
        let result: Record<string, unknown>;
        try {
          result = JSON.parse(text);
        } catch {
          setAnalyzeError(`Erreur serveur upload chunk ${i + 1}/${totalChunks} : ${text.slice(0, 200)}`);
          return;
        }
        if (!res.ok) {
          setAnalyzeError((result.error as string) ?? `Erreur upload chunk ${i + 1}/${totalChunks}`);
          return;
        }
        if (result.storagePath) storagePath = result.storagePath as string;
      }

      if (!storagePath) {
        setAnalyzeError("Erreur : aucun chemin de stockage retourné");
        return;
      }

      // 2. Analyser via l'API (envoie seulement le chemin, pas le fichier)
      const analyzeRes = await fetch("/api/import/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storagePath }),
      });
      const analyzeText = await analyzeRes.text();
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(analyzeText);
      } catch {
        setAnalyzeError(`Erreur serveur analyse : ${analyzeText.slice(0, 200)}`);
        return;
      }
      if (!analyzeRes.ok) {
        setAnalyzeError((data.error as string) ?? "Erreur lors de l'analyse");
        return;
      }
      const extracted=aiToForm(data as Record<string, unknown>);
      remember(extracted.bail);setForm(extracted);
      setStep("review");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erreur lors de l'analyse";
      setAnalyzeError(msg);
    } finally {
      setIsAnalyzing(false);
    }
  }

  function updateImmeuble(updates: Partial<ImmeubleForm>) {
    setForm((f) => ({ ...f, immeuble: { ...f.immeuble, ...updates } }));
  }
  function updateLot(updates: Partial<LotForm>) {
    setForm((f) => ({ ...f, lot: { ...f.lot, ...updates } }));
  }
  function updateLocataire(updates: Partial<LocataireForm>) {
    setForm((f) => ({ ...f, locataire: { ...f.locataire, ...updates } }));
  }
  function updateBail(updates: Partial<BailForm>) {
    setForm((f) => ({ ...f, bail: { ...f.bail, ...updates } }));
  }

  function validateForm(): string | null {
    if (!useExistingBuilding) {
      if (!form.immeuble.name) return "Nom de l'immeuble requis";
      if (!form.immeuble.addressLine1) return "Adresse de l'immeuble requise";
      if (!form.immeuble.city) return "Ville requise";
      if (!form.immeuble.postalCode) return "Code postal requis";
    } else if (!existingBuildingId) {
      return "Sélectionner un immeuble existant";
    }
    if (!useExistingLot) {
      if (!form.lot.number) return "Numéro de lot requis";
    } else if (!existingLotId) {
      return "Sélectionner un lot existant";
    }
    if (!useExistingTenant) {
      if (!form.locataire.email) return "Email du locataire requis";
      if (form.locataire.entityType === "PERSONNE_MORALE" && !form.locataire.companyName) return "Raison sociale requise";
      if (form.locataire.entityType === "PERSONNE_PHYSIQUE" && (!form.locataire.firstName || !form.locataire.lastName)) return "Prénom et nom du locataire requis";
    } else if (!existingTenantId) {
      return "Sélectionner un locataire existant";
    }
    if (!form.bail.startDate) return "Date de début du bail requise";
    // Saisies numériques en texte (virgule acceptée) : contrôlées ici, converties dans doImport.
    const b = form.bail;
    const numberError = checkNumberFields([
      ...(!useExistingLot ? [{ id: "lot-area", label: "Surface du lot", value: form.lot.area, required: true, min: 0 }] : []),
      { id: "bail-durationMonths", label: "Durée (mois)", value: b.durationMonths, integer: true, min: 1 },
      { id: "bail-baseRentHT", label: "Loyer HT", value: b.baseRentHT, required: true, min: 0 },
      { id: "bail-depositAmount", label: "Dépôt de garantie", value: b.depositAmount, min: 0 },
      { id: "bail-vatRate", label: "Taux de TVA", value: b.vatRate, min: 0, max: 100 },
      { id: "bail-baseIndexValue", label: "Indice de base", value: b.baseIndexValue, min: 0 },
      { id: "bail-fixedAnnualIndexationRate", label: "Taux annuel d'indexation", value: b.fixedAnnualIndexationRate, min: -50, max: 50 },
      { id: "bail-billingAnchorDay", label: "Jour de facturation", value: b.billingAnchorDay, integer: true, min: 1, max: 31 },
      { id: "bail-billingAnchorMonth", label: "Mois de facturation", value: b.billingAnchorMonth, integer: true, min: 1, max: 12 },
      { id: "bail-revisionFrequency", label: "Fréquence de révision (mois)", value: b.revisionFrequency, integer: true, min: 1 },
      { id: "bail-revisionCustomDay", label: "Jour de révision", value: b.revisionCustomDay, integer: true, min: 1, max: 31 },
      { id: "bail-revisionCustomMonth", label: "Mois de révision", value: b.revisionCustomMonth, integer: true, min: 1, max: 12 },
      { id: "bail-rentFreeMonths", label: "Franchise (mois)", value: b.rentFreeMonths, integer: true, min: 0 },
      { id: "bail-entryFee", label: "Pas-de-porte", value: b.entryFee, min: 0 },
      ...(b.isThirdPartyManaged
        ? [
            { id: "bail-managementFeeValue", label: "Honoraires de gestion", value: b.managementFeeValue, min: 0 },
            { id: "bail-managementFeeVatRate", label: "TVA sur honoraires", value: b.managementFeeVatRate, min: 0, max: 100 },
          ]
        : []),
    ]);
    if (numberError) return numberError.message;
    return null;
  }

  function doImport() {
    if (!societyId) return;
    setImportError("");

    const input = buildImportInput(form, {
      existingBuildingId: useExistingBuilding ? existingBuildingId : undefined,
      existingLotId: useExistingLot ? existingLotId : undefined,
      existingTenantId: useExistingTenant ? existingTenantId : undefined,
    });

    startTransition(async () => {
      const res = await withEndOfPeriodConfirmation(
        (acceptEndOfPeriodWarning) => importFromPdf(societyId, input, { acceptEndOfPeriodWarning }),
        confirmEndOfPeriod,
      );
      if (res.success && res.data) {
        // A209 : bail créé ; l'archivage du PDF est un second résultat, affiché à part.
        setArchive(file ? { status: "pending" } : { status: "none" });
        if (file) {
          const outcome = await archiveImportedLeasePdf(file, { societyId, leaseId: res.data.leaseId, lotId: res.data.lotId });
          setArchive(outcome.ok ? { status: "ok" } : { status: "failed", error: outcome.error });
        }
        setResult(res.data);
        setStep("success");
      } else {
        setImportError(res.error ?? "Erreur lors de l'import");
      }
    });
  }

  function handleImport() {
    if (!societyId) return;
    const err = validateForm();
    if (err) { setImportError(err); return; }
    setImportError("");
    setConfirmOpen(true);
  }

  // ─── Render ────────────────────────────────────────────────────────────────

  const tenantName = useExistingTenant
    ? tenants.find((t) => t.id === existingTenantId) ? tenantLabel(tenants.find((t) => t.id === existingTenantId)!) : ""
    : form.locataire.entityType === "PERSONNE_MORALE"
      ? form.locataire.companyName
      : `${form.locataire.firstName} ${form.locataire.lastName}`.trim();

  const buildingName = useExistingBuilding
    ? buildings.find((b) => b.id === existingBuildingId)?.name ?? ""
    : form.immeuble.name;

  return (
    <div className="space-y-6 max-w-5xl">
      <AiConfirmDialog
        open={confirmOpen}
        description="Bail extrait depuis le PDF"
        lines={[
          { label: "Immeuble", value: buildingName },
          { label: "Lot", value: form.lot.number ? `Lot ${form.lot.number} — ${form.lot.lotType}` : undefined },
          { label: "Surface", value: form.lot.area ? `${form.lot.area} m²` : undefined },
          { label: "Locataire", value: tenantName },
          { label: "Type de bail", value: form.bail.leaseType },
          { label: "Destination", value: form.bail.destination || undefined },
          { label: "Loyer HT", value: form.bail.baseRentHT ? `${numberOr(form.bail.baseRentHT, 0).toLocaleString("fr-FR")} € / ${FREQ_PERIOD_LABELS[form.bail.paymentFrequency] ?? "mois"}` : undefined },
          { label: "Début", value: form.bail.startDate },
          { label: "Durée", value: form.bail.durationMonths ? `${form.bail.durationMonths} mois` : undefined },
          { label: "Indice", value: form.bail.indexType || undefined },
          { label: "Indice de base", value: form.bail.baseIndexValue ? `${form.bail.baseIndexValue} (${form.bail.baseIndexQuarter || "?"})` : undefined },
        ]}
        onConfirm={() => { setConfirmOpen(false); doImport(); }}
        onCancel={() => setConfirmOpen(false)}
      />

      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-4">
        <Button aria-label="Retour" variant="ghost" size="icon" onClick={() => router.back()}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Migration guidée par PDF</h1>
          <p className="text-muted-foreground text-sm">
            Reprenez un bail existant : l&apos;IA extrait les données, vous vérifiez, puis MyGestia crée immeuble, lot, locataire et bail.
          </p>
        </div>
        </div>
        <Button asChild variant="outline" className="gap-1.5 sm:mt-1">
          <Link href="/import/en-masse">
            <FileSpreadsheet className="h-4 w-4" />
            Import CSV / Excel
          </Link>
        </Button>
      </div>

      {/* Steps indicator */}
      <div className="flex items-center gap-2 text-sm">
        {(["upload", "review", "success"] as const).map((s, i) => (
          <div key={s} className="flex items-center gap-2">
            <div className={cn(
              "flex h-6 w-6 items-center justify-center rounded-full text-xs font-medium",
              step === s ? "bg-primary text-primary-foreground" :
              (["upload", "review", "success"].indexOf(step) > i)
                ? "bg-primary/20 text-primary"
                : "bg-muted text-muted-foreground"
            )}>
              {i + 1}
            </div>
            <span className={cn(
              "text-xs",
              step === s ? "text-foreground font-medium" : "text-muted-foreground"
            )}>
              {s === "upload" ? "Importation PDF" : s === "review" ? "Vérification" : "Terminé"}
            </span>
            {i < 2 && <div className="h-px w-6 bg-border" />}
          </div>
        ))}
      </div>

      {/* ── Step 1: Upload ── */}
      {step === "upload" && (
        <div className="space-y-4">
        <Card>
          <CardHeader className="pb-0">
            <div className="grid gap-3 md:grid-cols-3">
              <div className="rounded-xl border border-border/60 bg-muted/35 p-4">
                <Building2 className="mb-3 h-5 w-5 text-primary" />
                <p className="text-sm font-medium">Structure reprise</p>
                <p className="mt-1 text-xs text-muted-foreground">Immeuble, lot et locataire sont préparés ensemble.</p>
              </div>
              <div className="rounded-xl border border-border/60 bg-muted/35 p-4">
                <Bot className="mb-3 h-5 w-5 text-primary" />
                <p className="text-sm font-medium">Extraction vérifiable</p>
                <p className="mt-1 text-xs text-muted-foreground">Aucune donnée n'est créée avant votre validation.</p>
              </div>
              <div className="rounded-xl border border-border/60 bg-muted/35 p-4">
                <ScrollText className="mb-3 h-5 w-5 text-primary" />
                <p className="text-sm font-medium">Premier bail opérationnel</p>
                <p className="mt-1 text-xs text-muted-foreground">Le bail débloque facturation, portail et reporting.</p>
              </div>
            </div>
          </CardHeader>
          <CardContent className="pt-6">
            <div
              className={cn(
                "relative flex flex-col items-center justify-center rounded-lg border-2 border-dashed p-12 transition-colors cursor-pointer",
                dragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/50 hover:bg-accent/30"
              )}
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                handleFileSelect(e.dataTransfer.files[0] ?? null);
              }}
            >
              <input
                ref={fileRef}
                type="file"
                accept=".pdf"
                className="hidden"
                onChange={(e) => handleFileSelect(e.target.files?.[0] ?? null)}
              />
              {file ? (
                <div className="flex flex-col items-center gap-3 text-center">
                  <FileText className="h-12 w-12 text-primary" />
                  <p className="font-medium">{file.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {(file.size / 1024 / 1024).toFixed(2)} Mo
                  </p>
                  <Badge variant="outline">PDF sélectionné</Badge>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3 text-center">
                  <Upload className="h-12 w-12 text-muted-foreground" />
                  <div>
                    <p className="font-medium">Glissez un PDF ou cliquez pour sélectionner</p>
                    <p className="text-sm text-muted-foreground mt-1">Bail commercial, dérogatoire ou précaire — max 15 Mo</p>
                  </div>
                </div>
              )}
            </div>

            {analyzeError && (
              <div className="mt-4 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {analyzeError}
              </div>
            )}

            <div className="mt-6 flex justify-end">
              <Button onClick={handleAnalyze} disabled={!file || isAnalyzing}>
                {isAnalyzing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Analyse en cours…
                  </>
                ) : (
                  <>
                    <Bot className="h-4 w-4" />
                    Analyser avec l&apos;IA
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </Button>
            </div>
          </CardContent>
        </Card>
        <Card className="border-dashed">
          <CardContent className="flex flex-col gap-4 pt-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-success/10 text-success">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-medium">Migration par tableur</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Importez en masse des locataires, contacts, immeubles ou lots depuis un fichier CSV ou Excel.
                </p>
              </div>
            </div>
            <Button asChild variant="outline" className="gap-1.5">
              <Link href="/import/en-masse">
                Ouvrir l&apos;import en masse
                <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
          </CardContent>
        </Card>
        </div>
      )}

      {/* ── Step 2: Review ── */}
      {step === "review" && (
        <>
          <div className="flex items-center gap-2 rounded-md border border-info-border bg-info-soft px-4 py-3 text-sm text-info">
            <Bot className="h-4 w-4 shrink-0" />
            Données extraites par l&apos;IA — vérifiez et corrigez si nécessaire avant d&apos;importer
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-4">
              <SectionImmeuble
                form={form.immeuble}
                onChange={updateImmeuble}
                buildings={buildings}
                useExisting={useExistingBuilding}
                existingId={existingBuildingId}
                onToggleExisting={() => { setUseExistingBuilding((v) => !v); setExistingBuildingId(""); }}
                onExistingChange={setExistingBuildingId}
              />
              <SectionLot
                form={form.lot}
                onChange={updateLot}
                lots={useExistingBuilding && existingBuildingId
                  ? lots.filter((l) => l.building.id === existingBuildingId && l.status === "VACANT")
                  : lots.filter((l) => l.status === "VACANT")}
                useExisting={useExistingLot}
                existingId={existingLotId}
                onToggleExisting={() => { setUseExistingLot((v) => !v); setExistingLotId(""); }}
                onExistingChange={setExistingLotId}
              />
            </div>
            <div className="space-y-4">
              <SectionLocataire
                form={form.locataire}
                onChange={updateLocataire}
                tenants={tenants}
                useExisting={useExistingTenant}
                existingId={existingTenantId}
                onToggleExisting={() => { setUseExistingTenant((v) => !v); setExistingTenantId(""); }}
                onExistingChange={setExistingTenantId}
              />
              {file && original && file.type==="application/pdf" && <SourceReview key={societyId} file={file} initial={original} current={form.bail}/>}
              {useExistingLot && <Neighbors societyId={societyId} lots={[existingLotId]} date={form.bail.startDate} months={form.bail.durationMonths}/>}
              <SectionBail form={form.bail} onChange={updateBail} agencies={agencies} />
            </div>
          </div>

          {importError && (
            <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {importError}
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            <Button variant="outline" onClick={() => { setStep("upload"); setImportError(""); }}>
              <ArrowLeft className="h-4 w-4" />
              Retour
            </Button>
            <Button onClick={handleImport} disabled={isPending}>
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              {isPending ? "Import en cours…" : "Importer"}
            </Button>
          </div>
        </>
      )}

      {/* ── Step 3: Success ── */}
      {step === "success" && result && (
        <Card>
          <CardContent className="pt-8 pb-8">
            <div className="flex flex-col items-center gap-4 text-center">
              <CheckCircle2 className="h-16 w-16 text-success" />
              <div>
                <h2 className="text-xl font-bold">Bail créé</h2>
                <p className="text-muted-foreground mt-1">
                  L&apos;immeuble, le lot, le locataire et le bail ont été créés
                </p>
                {archive.status === "ok" && (
                  <p className="mt-1 text-sm text-success">Le PDF du bail est archivé dans les documents du bail.</p>
                )}
              </div>
              {archive.status === "failed" && (
                <div role="alert" className="w-full max-w-xl rounded-md border border-warning-border bg-warning-soft px-4 py-3 text-left text-sm text-warning">
                  <p className="font-medium">Le bail est créé, mais le PDF n&apos;a pas été archivé.</p>
                  <p className="mt-1">{archive.error} Déposez à nouveau le PDF : il sera rattaché au bail déjà créé, sans nouvel import.</p>
                  <input
                    ref={retryFileRef}
                    type="file"
                    accept=".pdf"
                    className="hidden"
                    aria-label="PDF du bail à déposer à nouveau"
                    onChange={(e) => { void retryArchive(e.target.files?.[0] ?? null); e.target.value = ""; }}
                  />
                  <div className="mt-3 flex flex-wrap gap-2">
                    {file && (
                      <Button size="sm" variant="outline" disabled={isRetryingArchive} onClick={() => void retryArchive(file)}>
                        {isRetryingArchive ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                        Déposer à nouveau le même PDF
                      </Button>
                    )}
                    <Button size="sm" variant="outline" disabled={isRetryingArchive} onClick={() => retryFileRef.current?.click()}>
                      <FileText className="h-4 w-4" />
                      Choisir un autre PDF
                    </Button>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-3 mt-2">
                <Button asChild variant="outline" size="sm">
                  <Link href={`/patrimoine/immeubles/${result.buildingId}`}>
                    <Building2 className="h-4 w-4" />
                    Voir l&apos;immeuble
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                </Button>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/locataires/${result.tenantId}`}>
                    <Users className="h-4 w-4" />
                    Voir le locataire
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                </Button>
                <Button asChild size="sm">
                  <Link href={`/baux/${result.leaseId}`}>
                    <ScrollText className="h-4 w-4" />
                    Voir le bail
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                </Button>
              </div>
              <Button
                variant="ghost"
                className="mt-2"
                onClick={() => {
                  setStep("upload");
                  setFile(null);
                  setForm(emptyReview());
                  setResult(null);
                  setArchive({ status: "none" });
                  setUseExistingBuilding(false);
                  setUseExistingTenant(false);
                  setExistingBuildingId("");
                  setExistingTenantId("");
                }}
              >
                Importer un autre bail
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
