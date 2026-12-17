"use client";

// Vérification, saisie et confirmation d'un compte rendu d'agence (A575,
// relecture R17) : ouvert juste après l'import ou depuis l'historique pour un
// compte rendu non rapproché. Un champ non lu par l'IA s'affiche « Non lu » et
// reste vide dans la saisie, jamais avec sa valeur de remplacement.

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSociety } from "@/providers/society-provider";
import {
  completeManagementReport,
  confirmManagementReport,
  getManagementReportSplit,
  type ManagementReportSplitPart,
} from "@/actions/management-report";
import {
  MANAGEMENT_REPORT_FIELD_LABELS,
  managementReportBlockingReason,
  noTransferNotice,
  type ManagementReportRequiredField,
} from "@/lib/management-report-completeness";
import { checkNumberFields, normalizeNumberInput, type NumberFieldRule } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Loader2, CheckCircle2, AlertTriangle, X } from "lucide-react";
import { formatCurrency } from "@/lib/utils";

export interface CRGReport {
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
}

export interface CRGAnalysis {
  id: string;
  missingFields: ManagementReportRequiredField[];
  report: CRGReport;
}

/** Date (objet ou chaîne) → chaîne ISO, pour un compte rendu renvoyé par une action serveur. */
export function toCRGReport(report: unknown): CRGReport {
  const r = report as Record<string, unknown>;
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));
  return { ...(r as unknown as CRGReport), periodStart: iso(r.periodStart), periodEnd: iso(r.periodEnd) };
}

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
const DATE_FIELDS = new Set<EditableField>(["periodStart", "periodEnd"]);

const EDITABLE_LABELS: Record<EditableField, string> = {
  ...MANAGEMENT_REPORT_FIELD_LABELS,
  chargesAmount: "Charges",
};

function emptyEdit(): Record<EditableField, string> {
  return Object.fromEntries(EDITABLE_FIELDS.map((f) => [f, ""])) as Record<EditableField, string>;
}

/** Valeurs de la saisie : un champ inconnu reste vide ; montants au format français. */
function editFromReport(analysis: CRGAnalysis): Record<EditableField, string> {
  const missing = new Set<string>(analysis.missingFields);
  const r = analysis.report;
  const out = emptyEdit();
  for (const field of EDITABLE_FIELDS) {
    if (missing.has(field)) continue;
    const value = r[field];
    if (value == null) continue;
    out[field] = DATE_FIELDS.has(field) ? String(value).slice(0, 10) : String(value).replace(".", ",");
  }
  return out;
}

function dayLabel(iso: string): string {
  return new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
}

export function CRGReviewPanel({
  analysis: initial,
  onClose,
  onConfirmed,
}: {
  analysis: CRGAnalysis;
  onClose?: () => void;
  onConfirmed?: () => void;
}) {
  const { activeSociety } = useSociety();
  const router = useRouter();
  const societyId = activeSociety?.id;
  const [analysis, setAnalysis] = useState<CRGAnalysis>(initial);
  const [edit, setEdit] = useState<Record<EditableField, string>>(() => editFromReport(initial));
  const [error, setError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const errorRef = useScrollToError(error);
  const [split, setSplit] = useState<ManagementReportSplitPart[]>([]);
  const [feeGap, setFeeGap] = useState<number | null>(null);

  // Répartition entre titulaires annoncée avant confirmation (décision du
  // 17/12/2026) : recalculée à l'ouverture et après chaque enregistrement.
  const reportVersion = `${analysis.report.periodStart}|${analysis.report.periodEnd}|${analysis.report.grossRent}|${analysis.report.feeAmountTTC}|${analysis.report.netTransfer}`;
  useEffect(() => {
    const societyIdForSplit = activeSociety?.id;
    if (!societyIdForSplit) return;
    let cancelled = false;
    getManagementReportSplit(societyIdForSplit, analysis.id).then((result) => {
      if (!cancelled) {
        setSplit(result.success && result.data ? result.data.parts : []);
        setFeeGap(result.success && result.data ? result.data.feeGap : null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeSociety?.id, analysis.id, reportVersion]);

  const missing = new Set<string>(analysis.missingFields);
  const missingPeriod = missing.has("periodStart") || missing.has("periodEnd");
  const amountOrUnknown = (field: "grossRent" | "feeAmountTTC" | "netTransfer") => {
    if (missing.has(field)) return "Non lu : à saisir";
    const value = analysis.report[field];
    if (field === "netTransfer" && value < 0) return `Dû à l'agence : ${formatCurrency(-value)}`;
    return formatCurrency(value);
  };
  const blocking = managementReportBlockingReason({
    aiAnalyzed: analysis.report.aiAnalyzed,
    aiRawResponse: analysis.report.aiRawResponse,
    periodStart: new Date(analysis.report.periodStart),
    periodEnd: new Date(analysis.report.periodEnd),
    netTransfer: analysis.report.netTransfer,
  });

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!societyId) return;
    setError(null);
    setInvalidField(null);

    // Contrôle à l'envoi (règle « Saisie numérique des formulaires ») : une
    // saisie illisible est signalée, jamais ignorée en silence.
    const rules: NumberFieldRule[] = EDITABLE_FIELDS.filter((f) => !DATE_FIELDS.has(f)).map((field) => ({
      id: `crg-${analysis.id}-${field}`,
      label: EDITABLE_LABELS[field],
      value: edit[field],
      // Le virement net peut être négatif (somme due à l'agence) ; les autres
      // montants restent positifs.
      ...(field === "netTransfer" ? {} : { min: 0 }),
    }));
    const numberError = checkNumberFields(rules);
    if (numberError) {
      setInvalidField(numberError.id);
      setError(numberError.message);
      return;
    }

    const values: Record<string, string | null> = {};
    for (const field of EDITABLE_FIELDS) {
      const raw = edit[field].trim();
      if (raw === "") {
        if (field === "chargesAmount") values[field] = null;
        continue;
      }
      values[field] = DATE_FIELDS.has(field) ? raw : normalizeNumberInput(raw);
    }

    setIsSaving(true);
    try {
      const result = await completeManagementReport(societyId, analysis.id, values);
      if (!result.success || !result.data) {
        throw new Error(result.error || "Erreur lors de l'enregistrement");
      }
      const next: CRGAnalysis = {
        id: analysis.id,
        report: toCRGReport(result.data.report),
        missingFields: result.data.missingFields,
      };
      setAnalysis(next);
      setEdit(editFromReport(next));
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Une erreur est survenue");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleConfirm() {
    if (!societyId) return;
    setIsConfirming(true);
    setError(null);
    setInvalidField(null);
    try {
      const result = await confirmManagementReport(societyId, analysis.id);
      if (!result.success) {
        throw new Error(result.error || "Erreur lors de la confirmation");
      }
      onConfirmed?.();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Une erreur est survenue");
    } finally {
      setIsConfirming(false);
    }
  }

  const formatPeriod = (start: string, end: string) => {
    const fmt = (d: string) =>
      new Date(d).toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });
    return `${fmt(start)} - ${fmt(end)}`;
  };

  const confidenceLabel = (score: number) => {
    if (score >= 0.8) return { text: "Élevée", variant: "success" as const };
    if (score >= 0.5) return { text: "Moyenne", variant: "warning" as const };
    return { text: "Faible", variant: "destructive" as const };
  };

  const alerts = analysis.report.aiRawResponse?.alerts;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-success" />
            Vérifier et confirmer le compte rendu
          </span>
          {onClose && (
            <Button type="button" variant="ghost" size="icon" aria-label="Fermer" onClick={onClose}>
              <X className="h-4 w-4" />
            </Button>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <div
            ref={errorRef}
            role="alert"
            tabIndex={-1}
            className="rounded-md border border-danger-border bg-danger-soft p-4"
          >
            <div className="flex items-center gap-3">
              <AlertTriangle className="h-5 w-5 text-danger" />
              <p className="text-sm text-danger">{error}</p>
            </div>
          </div>
        )}

        <div>
          <p className="text-sm text-muted-foreground">Période</p>
          <p className="text-sm font-medium">
            {missingPeriod
              ? "Non lue : à saisir"
              : formatPeriod(analysis.report.periodStart, analysis.report.periodEnd)}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <p className="text-xs text-muted-foreground">Loyer brut</p>
            <p className="text-sm font-medium">{amountOrUnknown("grossRent")}</p>
          </div>
          {analysis.report.chargesAmount != null && (
            <div>
              <p className="text-xs text-muted-foreground">Charges</p>
              <p className="text-sm font-medium">{formatCurrency(analysis.report.chargesAmount)}</p>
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

        {Array.isArray(alerts) && alerts.length > 0 && (
          <div className="rounded-md border border-danger-border bg-danger-soft p-3">
            <p className="text-xs font-medium text-danger mb-1">Alertes détectées</p>
            <ul className="list-disc list-inside space-y-0.5">
              {alerts.map((alert, i) => (
                <li key={i} className="text-xs text-danger">
                  {alert}
                </li>
              ))}
            </ul>
          </div>
        )}

        {blocking && (
          <div className="rounded-md border border-warning-border bg-warning-soft p-3">
            <p className="text-sm text-warning">{blocking}</p>
          </div>
        )}

        {!blocking && feeGap !== null && (
          <div role="alert" className="rounded-md border border-warning-border bg-warning-soft p-3">
            <p className="text-sm text-warning">
              Écart inhabituel : la part gardée par l&apos;agence (loyer facturé moins virement net)
              {feeGap > 0 ? " dépasse " : " est inférieure à "}ses honoraires TTC de {formatCurrency(Math.abs(feeGap))}. Vérifiez le compte rendu (loyer déjà TTC, taux de TVA du
              bail, autre retenue de l&apos;agence) avant de confirmer : cet écart sera enregistré comme encaissé par
              l&apos;agence.
            </p>
          </div>
        )}

        {!blocking && split.length > 1 && (
          <div className="rounded-md border border-warning-border bg-warning-soft p-3 space-y-1">
            <p className="text-sm font-medium text-warning">
              La période est partagée entre plusieurs titulaires : {split.length} factures seront créées, une par
              période de titularité, au prorata des jours.
            </p>
            <ul className="list-disc list-inside space-y-0.5">
              {split.map((part, i) => (
                <li key={i} className="text-sm text-warning">
                  {part.tenantName}, du {dayLabel(part.start)} au {dayLabel(part.end)} ({part.days}/{part.totalDays} jours) :
                  loyer {formatCurrency(part.grossRent)}, honoraires {formatCurrency(part.feeAmountTTC)}, virement{" "}
                  {formatCurrency(part.netTransfer)}
                </li>
              ))}
            </ul>
            <p className="text-xs text-warning">
              Les factures créées sont réglées et ne pourront plus être modifiées. Si l&apos;agence a réparti
              autrement, vérifiez avec elle avant de confirmer : après confirmation, une facture ne se corrige que par
              un avoir qui l&apos;annule entièrement.
            </p>
          </div>
        )}

        {!blocking && noTransferNotice(analysis.report.netTransfer) && (
          <div className="rounded-md border border-warning-border bg-warning-soft p-3">
            <p className="text-sm text-warning">{noTransferNotice(analysis.report.netTransfer)}</p>
          </div>
        )}

        <form onSubmit={handleSave} noValidate className="space-y-3 rounded-md border p-3">
          <p className="text-sm font-medium">Vérifier ou saisir les valeurs du compte rendu</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {EDITABLE_FIELDS.map((field) => {
              const isDate = DATE_FIELDS.has(field);
              const inputId = `crg-${analysis.id}-${field}`;
              return (
                <div key={field} className="space-y-1">
                  <Label htmlFor={inputId}>
                    {EDITABLE_LABELS[field]}
                    {missing.has(field) && <span className="ml-1 text-danger">(non lu)</span>}
                  </Label>
                  <Input
                    id={inputId}
                    type={isDate ? "date" : "text"}
                    // Virement net : clavier texte, pour pouvoir taper le signe moins.
                    inputMode={isDate ? undefined : field === "netTransfer" ? "text" : "decimal"}
                    value={edit[field]}
                    aria-invalid={invalidField === inputId || undefined}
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
  );
}
