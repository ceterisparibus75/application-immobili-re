"use client";

import { useState } from "react";
import { useSociety } from "@/providers/society-provider";
import {
  uploadAndAnalyzeReport,
  confirmManagementReport,
  completeManagementReport,
} from "@/actions/management-report";
import {
  MANAGEMENT_REPORT_FIELD_LABELS,
  managementReportBlockingReason,
  type ManagementReportRequiredField,
} from "@/lib/management-report-completeness";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Loader2, Upload, CheckCircle2, AlertTriangle } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { useRouter } from "next/navigation";

interface AnalysisResult {
  id: string;
  missingFields: ManagementReportRequiredField[];
  report: {
    id: string;
    periodStart: string;
    periodEnd: string;
    grossRent: number;
    chargesAmount: number | null;
    feeAmountHT: number;
    feeAmountTTC: number;
    netTransfer: number;
    aiAnalyzed: boolean;
    aiConfidence: number | null;
    aiRawResponse: {
      alerts?: string[];
      [key: string]: unknown;
    } | null;
  };
}

// Champs modifiables avant confirmation (A575) : les champs obligatoires et les charges.
const EDITABLE_FIELDS = [
  "periodStart",
  "periodEnd",
  "grossRent",
  "chargesAmount",
  "feeAmountHT",
  "feeAmountTTC",
  "netTransfer",
] as const;
type EditableField = (typeof EDITABLE_FIELDS)[number];

const EDITABLE_LABELS: Record<EditableField, string> = {
  ...MANAGEMENT_REPORT_FIELD_LABELS,
  chargesAmount: "Charges",
};

function emptyEdit(): Record<EditableField, string> {
  return Object.fromEntries(EDITABLE_FIELDS.map((f) => [f, ""])) as Record<EditableField, string>;
}

/** Valeurs du formulaire de saisie : un champ inconnu reste vide, jamais prérempli par la valeur de remplacement. */
function editFromReport(analysis: AnalysisResult): Record<EditableField, string> {
  const missing = new Set<string>(analysis.missingFields);
  const r = analysis.report;
  const out = emptyEdit();
  for (const field of EDITABLE_FIELDS) {
    if (missing.has(field)) continue;
    const value = r[field];
    if (value == null) continue;
    out[field] = field === "periodStart" || field === "periodEnd" ? String(value).slice(0, 10) : String(value);
  }
  return out;
}

export function CRGUploadForm({ leaseId }: { leaseId: string }) {
  const { activeSociety } = useSociety();
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [edit, setEdit] = useState<Record<EditableField, string>>(emptyEdit());

  const societyId = activeSociety?.id;

  function showAnalysis(next: AnalysisResult) {
    setAnalysis(next);
    setEdit(editFromReport(next));
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!analysis || !societyId) return;
    setIsSaving(true);
    setError(null);
    try {
      const values: Record<string, string | number | null> = {};
      for (const field of EDITABLE_FIELDS) {
        const raw = edit[field].trim();
        if (raw === "") {
          if (field === "chargesAmount") values[field] = null;
          continue;
        }
        values[field] = field === "periodStart" || field === "periodEnd" ? raw : Number(raw.replace(",", "."));
      }
      const result = await completeManagementReport(societyId, analysis.id, values);
      if (!result.success || !result.data) {
        throw new Error(result.error || "Erreur lors de l'enregistrement");
      }
      showAnalysis({
        id: analysis.id,
        report: result.data.report as AnalysisResult["report"],
        missingFields: result.data.missingFields,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Une erreur est survenue");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !societyId) return;

    setIsUploading(true);
    setError(null);
    setAnalysis(null);

    try {
      // 1. Get signed upload URL
      const signedRes = await fetch("/api/storage/signed-upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          contentType: file.type,
          fileSize: file.size,
          societyId,
          entityFolder: `crg/${leaseId}`,
        }),
      });

      if (!signedRes.ok) {
        const err = await signedRes.json();
        throw new Error(err.error || "Erreur lors de la création de l'URL d'upload");
      }

      const { signedUrl, token, storagePath, bucket, anonKey, supabaseUrl } = await signedRes.json();

      // 2. Upload file to Supabase Storage via signed URL
      const uploadRes = await fetch(signedUrl, {
        method: "PUT",
        headers: {
          "Content-Type": file.type,
          Authorization: `Bearer ${anonKey}`,
          "x-upsert": "true",
        },
        body: file,
      });

      if (!uploadRes.ok) {
        throw new Error("Erreur lors de l'upload du fichier");
      }

      // Build file URL for AI analysis
      const fileUrl = `${supabaseUrl}/storage/v1/object/${bucket}/${storagePath}?token=${token}`;

      // 3. Call server action for AI analysis
      const result = await uploadAndAnalyzeReport(societyId, leaseId, fileUrl, storagePath);

      if (!result.success) {
        throw new Error(result.error || "Erreur lors de l'analyse");
      }

      showAnalysis(result.data as AnalysisResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Une erreur est survenue");
    } finally {
      setIsUploading(false);
    }
  }

  async function handleConfirm() {
    if (!analysis || !societyId) return;

    setIsConfirming(true);
    setError(null);

    try {
      const result = await confirmManagementReport(societyId, analysis.id);

      if (!result.success) {
        throw new Error(result.error || "Erreur lors de la confirmation");
      }

      setAnalysis(null);
      setFile(null);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Une erreur est survenue");
    } finally {
      setIsConfirming(false);
    }
  }

  const formatPeriod = (start: string, end: string) => {
    const fmt = (d: string) =>
      new Date(d).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
    return `${fmt(start)} - ${fmt(end)}`;
  };

  const missing = new Set<string>(analysis?.missingFields ?? []);
  const missingPeriod = missing.has("periodStart") || missing.has("periodEnd");
  const amountOrUnknown = (field: "grossRent" | "feeAmountTTC" | "netTransfer") =>
    !analysis || missing.has(field) ? "Non lu : à saisir" : formatCurrency(analysis.report[field]);
  const blocking = analysis
    ? managementReportBlockingReason({
        aiAnalyzed: analysis.report.aiAnalyzed,
        aiRawResponse: analysis.report.aiRawResponse,
        periodStart: new Date(analysis.report.periodStart),
        periodEnd: new Date(analysis.report.periodEnd),
        netTransfer: analysis.report.netTransfer,
      })
    : null;

  const confidenceLabel = (score: number) => {
    if (score >= 0.8) return { text: "Élevée", variant: "success" as const };
    if (score >= 0.5) return { text: "Moyenne", variant: "warning" as const };
    return { text: "Faible", variant: "destructive" as const };
  };

  return (
    <div className="space-y-4">
      {/* Upload form */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Upload className="h-4 w-4" />
            Importer un compte rendu de gestion
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="block w-full text-sm text-muted-foreground file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-medium file:bg-primary file:text-primary-foreground hover:file:bg-primary/90 file:cursor-pointer"
                disabled={isUploading}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Formats acceptés : PDF, JPG, PNG
              </p>
            </div>
            <Button type="submit" disabled={!file || isUploading || !societyId}>
              {isUploading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Analyse en cours...
                </>
              ) : (
                <>
                  <Upload className="mr-2 h-4 w-4" />
                  Importer et analyser
                </>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Error */}
      {error && (
        <div className="rounded-md border border-danger-border bg-danger-soft p-4">
          <div className="flex items-center gap-3">
            <AlertTriangle className="h-5 w-5 text-danger" />
            <p className="text-sm text-danger">{error}</p>
          </div>
        </div>
      )}

      {/* AI Analysis Result */}
      {analysis && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="h-4 w-4 text-success" />
              Résultat de l&apos;analyse
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Period */}
            <div>
              <p className="text-sm text-muted-foreground">Période</p>
              <p className="text-sm font-medium">
                {missingPeriod
                  ? "Non lue : à saisir"
                  : formatPeriod(analysis.report.periodStart, analysis.report.periodEnd)}
              </p>
            </div>

            {/* Financial details */}
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div>
                <p className="text-xs text-muted-foreground">Loyer brut</p>
                <p className="text-sm font-medium">{amountOrUnknown("grossRent")}</p>
              </div>
              {analysis.report.chargesAmount != null && (
                <div>
                  <p className="text-xs text-muted-foreground">Charges</p>
                  <p className="text-sm font-medium">
                    {formatCurrency(analysis.report.chargesAmount)}
                  </p>
                </div>
              )}
              <div>
                <p className="text-xs text-muted-foreground">Honoraires TTC</p>
                <p className="text-sm font-medium">{amountOrUnknown("feeAmountTTC")}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Virement net</p>
                <p className="text-lg font-bold text-success">{amountOrUnknown("netTransfer")}</p>
              </div>
            </div>

            {/* Confidence score */}
            {analysis.report.aiConfidence != null && (
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <p className="text-xs text-muted-foreground">Confiance IA</p>
                  <Badge variant={confidenceLabel(analysis.report.aiConfidence).variant}>
                    {confidenceLabel(analysis.report.aiConfidence).text} (
                    {Math.round(analysis.report.aiConfidence * 100)}%)
                  </Badge>
                </div>
                <div className="h-2 w-full rounded-full bg-muted">
                  <div
                    className="h-2 rounded-full bg-primary transition-all"
                    style={{ width: `${Math.round(analysis.report.aiConfidence * 100)}%` }}
                  />
                </div>
              </div>
            )}

            {/* Alerts */}
            {analysis.report.aiRawResponse?.alerts &&
              (analysis.report.aiRawResponse.alerts as string[]).length > 0 && (
                <div className="rounded-md border border-danger-border bg-danger-soft p-3">
                  <p className="text-xs font-medium text-danger mb-1">
                    Alertes détectées
                  </p>
                  <ul className="list-disc list-inside space-y-0.5">
                    {(analysis.report.aiRawResponse.alerts as string[]).map(
                      (alert: string, i: number) => (
                        <li key={i} className="text-xs text-danger">
                          {alert}
                        </li>
                      )
                    )}
                  </ul>
                </div>
              )}

            {/* Saisie des champs non lus ou à corriger (A575) */}
            {blocking && (
              <div className="rounded-md border border-warning-border bg-warning-soft p-3">
                <p className="text-sm text-warning">{blocking}</p>
              </div>
            )}
            <form onSubmit={handleSave} className="space-y-3 rounded-md border p-3">
              <p className="text-sm font-medium">Vérifier ou saisir les valeurs du compte rendu</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {EDITABLE_FIELDS.map((field) => {
                  const isDate = field === "periodStart" || field === "periodEnd";
                  const inputId = `crg-${field}`;
                  return (
                    <div key={field} className="space-y-1">
                      <Label htmlFor={inputId}>
                        {EDITABLE_LABELS[field]}
                        {missing.has(field) && <span className="ml-1 text-danger">(non lu)</span>}
                      </Label>
                      <Input
                        id={inputId}
                        type={isDate ? "date" : "number"}
                        step={isDate ? undefined : "0.01"}
                        min={isDate ? undefined : "0"}
                        value={edit[field]}
                        onChange={(e) => setEdit((prev) => ({ ...prev, [field]: e.target.value }))}
                        disabled={isSaving}
                      />
                    </div>
                  );
                })}
              </div>
              <Button type="submit" variant="outline" disabled={isSaving}>
                {isSaving ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Enregistrement...
                  </>
                ) : (
                  "Enregistrer les valeurs"
                )}
              </Button>
            </form>

            {/* Confirm button */}
            <Button onClick={handleConfirm} disabled={isConfirming || Boolean(blocking)} className="w-full sm:w-auto">
              {isConfirming ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Confirmation en cours...
                </>
              ) : (
                "Confirmer et créer les écritures"
              )}
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
