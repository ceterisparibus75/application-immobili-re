"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  Info,
  Loader2,
  MailCheck,
  Settings,
  ShieldAlert,
  TrendingUp,
} from "lucide-react";
import { toast } from "sonner";
import { createManualRevision, type LeaseIndexationOverview } from "@/actions/rent-revision";
import type { SocietyRevisionItem } from "@/actions/rent-revision-list";
import { REGIME_SHORT_LABELS, RevisionActions } from "@/components/revisions/revision-actions";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/utils";

export type UpcomingRent = {
  /** Loyer appliqué jusqu'à la veille de la date d'effet */
  inForceRentHT: number;
  /** Loyer révisé (déjà porté par le bail) */
  upcomingRentHT: number;
  effectiveDate: string;
};

/** Clauses particulières d'indexation du bail. */
export type IndexationClauses = {
  upOnly: boolean;
  floorPct: number | null;
  capPct: number | null;
};

const fmtClausePct = (pct: number) => `${pct > 0 ? "+" : ""}${pct.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %`;

/** Libellés des clauses actives et note juridique selon le régime. */
function describeClauses(
  clauses: IndexationClauses | null,
  regime: string | null,
): { items: string[]; warning: string | null } | null {
  if (!clauses) return null;
  const items: string[] = [];
  if (clauses.upOnly) items.push("Hausse uniquement");
  if (clauses.floorPct !== null) items.push(`Plancher ${fmtClausePct(clauses.floorPct)} / révision`);
  if (clauses.capPct !== null) items.push(`Plafond ${fmtClausePct(clauses.capPct)} / révision`);
  if (items.length === 0) return null;
  let warning: string | null = null;
  const blocksDecrease = clauses.upOnly || (clauses.floorPct !== null && clauses.floorPct >= 0);
  if (regime === "LOI_1989" && (clauses.upOnly || clauses.floorPct !== null)) {
    warning = "Habitation (loi 1989) : la clause « hausse uniquement » et le plancher sont ignorés, le loyer suit l'IRL. Seul le plafond s'applique.";
  } else if ((regime === "ECHELLE_MOBILE" || regime === "REVISION_TRIENNALE") && blocksDecrease) {
    warning =
      "Clause empêchant toute baisse : réputée non écrite en bail commercial (Cass. 3e civ., 14/01/2016 et 29/11/2018). Appliquée au calcul, à faire valider juridiquement.";
  }
  return { items, warning };
}

/** Codes de blocage qui demandent une action sur le bail (rouge) plutôt qu'une attente. */
const BLOCKING_CODES = new Set([
  "RENT_CHANGED",
  "FIXED_RATE_MISSING",
  "BASE_QUARTER_MISSING",
  "BASE_INDEX_MISSING",
  "INDEX_HISTORY_MISSING",
  "VARIATION_TOO_HIGH",
  "DPE_FREEZE",
]);

const INFO_TITLES: Record<string, string> = {
  INDEX_NOT_PUBLISHED: "En attente de parution INSEE",
  NOT_DUE: "Prochaine échéance",
  NO_CHANGE: "Sans variation",
  LEASE_INACTIVE: "Bail inactif",
};

function IndexRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-sm font-medium">{value}</p>
    </div>
  );
}

export function LeaseIndexationPanel({
  leaseId,
  societyId,
  indexation,
  isActive,
  canEdit = false,
  revisions = [],
  upcomingRent = null,
  clauses = null,
}: {
  leaseId: string;
  societyId: string;
  indexation: LeaseIndexationOverview | null;
  isActive: boolean;
  /** Droit de modification de l'utilisateur (GESTIONNAIRE et plus). */
  canEdit?: boolean;
  revisions?: SocietyRevisionItem[];
  upcomingRent?: UpcomingRent | null;
  clauses?: IndexationClauses | null;
}) {
  const router = useRouter();
  const [isGenerating, setIsGenerating] = useState(false);

  async function handleGenerateRevision() {
    if (!indexation?.canGenerateRevision) return;

    setIsGenerating(true);
    const result = await createManualRevision(societyId, {
      leaseId,
      newIndexQuarter:
        indexation.referenceIndexQuarter && indexation.referenceIndexYear
          ? `${indexation.referenceIndexQuarter} ${indexation.referenceIndexYear}`
          : undefined,
    });
    setIsGenerating(false);

    if (result.success) {
      toast.success(
        result.data?.autoValidated
          ? "Aucune variation d'indice : échéance enregistrée comme traitée"
          : "Révision préparée : à valider puis notifier au locataire",
      );
      router.refresh();
    } else {
      toast.error(result.error ?? "Impossible de préparer la révision");
    }
  }

  if (!indexation) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
            Indexation du loyer
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">Impossible de charger le résumé d&apos;indexation.</p>
        </CardContent>
      </Card>
    );
  }

  const pending = indexation.pendingRevision;
  const pendingItem = pending ? (revisions.find((r) => r.id === pending.id) ?? null) : null;
  const isFixed = indexation.indexType === "POURCENTAGE_FIXE";
  const isBlocking = indexation.blockCode !== null && BLOCKING_CODES.has(indexation.blockCode);
  // Le motif « révision en attente » est déjà porté par le bloc de la proposition.
  const showBlockReason =
    indexation.blockReason && indexation.blockCode !== "PENDING_EXISTS" && indexation.blockCode !== "NOT_INDEXED";
  const clauseSummary = describeClauses(clauses, indexation.regime);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
            Indexation du loyer
          </CardTitle>
          <Badge variant={indexation.statusVariant} className="shrink-0">
            {indexation.statusLabel}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!indexation.isIndexed ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Ce bail n&apos;a pas de clause d&apos;indexation configurée.</p>
            {isActive && (
              <Button variant="outline" size="sm" className="gap-1.5" asChild>
                <Link href={`/baux/${leaseId}/modifier`}>
                  <Settings className="h-3.5 w-3.5" />
                  Configurer l&apos;indexation
                </Link>
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
              <IndexRow
                label="Régime"
                value={
                  <span>
                    {indexation.regime ? (REGIME_SHORT_LABELS[indexation.regime] ?? indexation.regime) : "—"}
                    <span className="block text-xs font-normal text-muted-foreground">
                      {indexation.regimeIsExplicit ? "Défini sur le bail" : "Déduit du type de bail"}
                    </span>
                  </span>
                }
              />
              <IndexRow label="Indice" value={isFixed ? "Taux fixe annuel" : (indexation.indexType ?? "—")} />
              <IndexRow
                label="Référence du bail"
                value={
                  isFixed
                    ? "Contractuelle"
                    : indexation.baseIndexValue
                      ? `${indexation.baseIndexValue}${indexation.baseIndexQuarter ? ` · ${indexation.baseIndexQuarter}` : ""}`
                      : "À compléter"
                }
              />
              {!isFixed && (
                <IndexRow
                  label="Indice applicable"
                  value={
                    indexation.referenceIndexValue
                      ? [indexation.referenceIndexValue, indexation.referenceIndexQuarter, indexation.referenceIndexYear]
                          .filter(Boolean)
                          .join(" · ")
                      : "Non paru"
                  }
                />
              )}
              <IndexRow
                label="Échéance"
                value={indexation.scheduledDate ? formatDate(indexation.scheduledDate) : "—"}
              />
              <IndexRow label="Fréquence" value={`Tous les ${indexation.revisionFrequency ?? 12} mois`} />
            </div>

            {clauseSummary && (
              <div className="space-y-2 rounded-md border border-dashed p-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">Clauses particulières :</span>
                  {clauseSummary.items.map((item) => (
                    <Badge key={item} variant="secondary" className="font-normal">
                      {item}
                    </Badge>
                  ))}
                </div>
                {clauseSummary.warning && (
                  <p className="flex gap-1.5 text-xs text-warning">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {clauseSummary.warning}
                  </p>
                )}
              </div>
            )}

            {upcomingRent && (
              <div className="grid gap-3 rounded-md border bg-muted/30 p-3 sm:grid-cols-2">
                <div>
                  <p className="text-xs text-muted-foreground">Loyer en vigueur</p>
                  <p className="text-sm font-semibold">{formatCurrency(upcomingRent.inForceRentHT)} HT</p>
                  <p className="text-xs text-muted-foreground">
                    jusqu&apos;à la veille du {formatDate(upcomingRent.effectiveDate)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Loyer à venir (révision validée)</p>
                  <p className="text-sm font-semibold text-primary">{formatCurrency(upcomingRent.upcomingRentHT)} HT</p>
                  <p className="text-xs text-muted-foreground">à compter du {formatDate(upcomingRent.effectiveDate)}</p>
                </div>
              </div>
            )}

            <div className="rounded-md border bg-muted/30 p-3">
              {pending ? (
                <div className="space-y-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <p className="text-sm font-medium">Révision en attente de validation</p>
                      <p className="text-xs text-muted-foreground">
                        Effet proposé au {formatDate(pending.effectiveDate)}
                        {pending.scheduledDate ? ` · échéance du ${formatDate(pending.scheduledDate)}` : ""}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                        <MailCheck className="h-3 w-3" />
                        {pendingItem?.notifiedAt
                          ? `Notifiée le ${formatDate(pendingItem.notifiedAt)}`
                          : "Pas encore notifiée au locataire"}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 text-sm">
                      <span className="text-muted-foreground">{formatCurrency(indexation.currentRentHT)}</span>
                      <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="font-semibold text-primary">{formatCurrency(pending.newRentHT)}</span>
                    </div>
                  </div>
                  {pending.formula && (
                    <p className="break-words font-mono text-xs text-muted-foreground">{pending.formula}</p>
                  )}
                  {pending.isStale && (
                    <p className="flex items-start gap-1.5 text-xs text-destructive">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      Le loyer du bail a changé depuis la proposition : recalculez-la avant de la valider.
                    </p>
                  )}
                  <RevisionActions
                    societyId={societyId}
                    canEdit={isActive}
                    canWrite={canEdit}
                    revision={{
                      id: pending.id,
                      status: "PROPOSEE",
                      isStale: pending.isStale,
                      notifiedAt: pendingItem?.notifiedAt ?? null,
                      notificationFileUrl: pendingItem?.notificationFileUrl ?? null,
                      notificationRecordPending: pendingItem?.notificationRecordPending ?? false,
                      letterToFile: pendingItem?.letterToFile ?? false,
                      notificationUncertain: pendingItem?.notificationUncertain ?? null,
                      lastAcceptedSendAt: pendingItem?.lastAcceptedSendAt ?? null,
                      regime: indexation.regime,
                    }}
                  />
                </div>
              ) : indexation.estimatedNewRentHT && indexation.blockCode !== "NO_CHANGE" ? (
                <div className="space-y-2">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm font-medium">
                      {indexation.canGenerateRevision ? "Loyer révisé calculé" : "Loyer révisé estimé"}
                    </p>
                    <div className="flex items-center gap-1.5 text-sm">
                      <span className="text-muted-foreground">{formatCurrency(indexation.currentRentHT)}</span>
                      <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="font-semibold text-primary">{formatCurrency(indexation.estimatedNewRentHT)}</span>
                    </div>
                  </div>
                  {indexation.formula && (
                    <p className="break-words font-mono text-xs text-muted-foreground">{indexation.formula}</p>
                  )}
                  {indexation.nextRevisionDate && (
                    <p className="text-xs text-muted-foreground">Date d&apos;effet : {formatDate(indexation.nextRevisionDate)}</p>
                  )}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {indexation.blockCode === "NO_CHANGE"
                    ? "Indice inchangé : l'échéance peut être enregistrée comme traitée, sans variation."
                    : "Aucun calcul disponible pour le moment."}
                </p>
              )}
            </div>

            {showBlockReason && (
              <div
                className={
                  isBlocking
                    ? "flex gap-2 rounded-md border border-danger-border bg-danger-soft/50 p-3 text-xs text-danger"
                    : indexation.blockCode === "NOT_DUE"
                      ? "flex gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground"
                      : "flex gap-2 rounded-md border border-warning-border bg-warning-soft/50 p-3 text-xs text-warning"
                }
              >
                {isBlocking ? <ShieldAlert className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
                <div className="space-y-1">
                  <p className="font-medium">
                    {isBlocking ? "Révision bloquée" : (INFO_TITLES[indexation.blockCode ?? ""] ?? "À noter")}
                  </p>
                  <p>{indexation.blockReason}</p>
                  {isBlocking && isActive && indexation.blockCode !== "RENT_CHANGED" && (
                    <Link href={`/baux/${leaseId}/modifier`} className="inline-block font-medium underline">
                      Compléter le bail
                    </Link>
                  )}
                </div>
              </div>
            )}

            {indexation.alerts.length > 0 && (
              <ul className="space-y-1.5">
                {indexation.alerts.map((alert) => (
                  <li
                    key={alert.code}
                    className="flex gap-2 rounded-md border border-warning-border bg-warning-soft/50 p-2.5 text-xs text-warning"
                  >
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    {alert.message}
                  </li>
                ))}
              </ul>
            )}

            {indexation.legalNote && (
              <p className="flex gap-2 text-xs text-muted-foreground">
                <Info className="h-3.5 w-3.5 shrink-0" />
                {indexation.legalNote}
              </p>
            )}

            <p className="text-xs text-muted-foreground">
              Dernier contrôle automatique :{" "}
              {indexation.lastRevisionCheckAt ? formatDateTime(indexation.lastRevisionCheckAt) : "jamais"}
              {indexation.lastRevisionCheckError ? (
                <span className="text-destructive"> — erreur : {indexation.lastRevisionCheckError}</span>
              ) : indexation.lastRevisionCheckAt ? (
                " — OK"
              ) : null}
            </p>

            <div className="flex flex-wrap items-center gap-2">
              {isActive && indexation.canGenerateRevision && (
                <Button size="sm" className="gap-1.5" onClick={handleGenerateRevision} disabled={isGenerating}>
                  {isGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                  {indexation.blockCode === "NO_CHANGE" ? "Enregistrer l'échéance (0 %)" : "Préparer la révision"}
                </Button>
              )}
              <Button variant="outline" size="sm" className="gap-1.5" asChild>
                <Link href={`/baux/${leaseId}/modifier`}>
                  <Settings className="h-3.5 w-3.5" />
                  Paramètres
                </Link>
              </Button>
              <Button variant="ghost" size="sm" className="gap-1.5" asChild>
                <Link href="/baux/revisions?onglet=indices">
                  <BarChart3 className="h-3.5 w-3.5" />
                  Indices INSEE
                </Link>
              </Button>
              <Button variant="ghost" size="sm" className="gap-1.5" asChild>
                <Link href="/baux/revisions">
                  <CalendarClock className="h-3.5 w-3.5" />
                  Révisions
                </Link>
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
