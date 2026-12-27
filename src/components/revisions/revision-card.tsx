"use client";

import Link from "next/link";
import { AlertTriangle, ArrowRight, MailCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { SocietyRevisionItem } from "@/actions/rent-revision-list";
import { formatCurrency, formatDate } from "@/lib/utils";
import { REGIME_SHORT_LABELS, RevisionActions, RevisionStatusBadge } from "./revision-actions";

function variationLabel(prev: number, next: number): string {
  if (prev === 0) return "+0,00 %";
  const pct = ((next - prev) / prev) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2).replace(".", ",")} %`;
}

/**
 * Révision de loyer (tous statuts) avec ses actions — utilisée par l'onglet
 * Loyer de la fiche bail, par /baux/revisions et par le suivi des révisions.
 */
export function RevisionCard({
  revision,
  societyId,
  showLease = false,
  confirmValidation = false,
  canEdit,
}: {
  revision: SocietyRevisionItem;
  societyId: string;
  /** Rôle autorisé à décider (GESTIONNAIRE+) ; le serveur contrôle de toute façon. Obligatoire. */
  canEdit: boolean;
  /** Affiche le locataire / lot et le lien vers le bail (liste société) */
  showLease?: boolean;
  confirmValidation?: boolean;
}) {
  const isIncrease = revision.newRentHT >= revision.previousRentHT;
  const isClosed = revision.status === "REJETEE" || revision.status === "RENONCEE";
  const leaseActive = revision.lease.status === "EN_COURS" && canEdit;

  return (
    <div className="space-y-2 py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            {showLease ? (
              <p className="truncate text-sm font-medium">
                Lot {revision.lease.lotNumber} — {revision.lease.tenantName}
              </p>
            ) : (
              <p className="text-sm font-medium">Effet au {formatDate(revision.effectiveDate)}</p>
            )}
            <RevisionStatusBadge status={revision.status} />
            <Badge variant="outline" className="text-xs">
              {revision.indexType === "POURCENTAGE_FIXE" ? "Taux fixe" : revision.indexType}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {showLease && <>Effet au {formatDate(revision.effectiveDate)} · </>}
            {revision.scheduledDate && <>Échéance {formatDate(revision.scheduledDate)} · </>}
            {REGIME_SHORT_LABELS[revision.regime] ?? revision.regime}
            {revision.indexType !== "POURCENTAGE_FIXE" && (
              <> · indice {revision.baseIndexValue} → {revision.newIndexValue}</>
            )}
          </p>
        </div>
        <div className="shrink-0 sm:text-right">
          <div className="flex items-center gap-1 text-sm sm:justify-end">
            <span className="text-muted-foreground">{formatCurrency(revision.previousRentHT)}</span>
            <ArrowRight className="h-3 w-3 text-muted-foreground" />
            <span className={isClosed ? "font-medium text-muted-foreground line-through" : "font-medium"}>
              {formatCurrency(revision.newRentHT)}
            </span>
          </div>
          <p
            className={`text-xs font-medium ${isIncrease ? "text-warning" : "text-success"}`}
          >
            {variationLabel(revision.previousRentHT, revision.newRentHT)}
          </p>
        </div>
      </div>

      {revision.formula && (
        <p className="break-words rounded bg-muted/50 px-2 py-1 font-mono text-xs text-muted-foreground">
          {revision.formula}
        </p>
      )}

      {revision.isStale && (
        <p className="flex items-start gap-1.5 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Le loyer du bail ({formatCurrency(revision.lease.currentRentHT)}) a changé depuis la proposition : recalculez-la
          avant de la valider.
        </p>
      )}

      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        {revision.notifiedAt ? (
          <span className="inline-flex items-center gap-1">
            <MailCheck className="h-3 w-3" />
            Notifiée le {formatDate(revision.notifiedAt)}
          </span>
        ) : (
          !isClosed && <span>Non notifiée</span>
        )}
        {revision.status === "VALIDEE" && revision.validatedAt && (
          <span>
            Validée le {formatDate(revision.validatedAt)}
            {revision.validatedByName ? ` par ${revision.validatedByName}` : ""}
          </span>
        )}
        {revision.source && <span>Source : {revision.source === "CRON" ? "automatique" : "manuelle"}</span>}
      </div>

      {isClosed && (
        <p className="rounded-md border bg-muted/30 px-2 py-1.5 text-xs">
          <span className="font-medium">{revision.status === "REJETEE" ? "Rejetée" : "Renonciation"}</span>
          {revision.rejectedAt && <> le {formatDate(revision.rejectedAt)}</>}
          {revision.rejectedByName && <> par {revision.rejectedByName}</>}
          {" — "}
          <span className="text-muted-foreground">Motif : {revision.rejectionReason || "non renseigné"}</span>
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <RevisionActions
          societyId={societyId}
          confirmValidation={confirmValidation}
          canEdit={leaseActive}
          canWrite={canEdit}
          size="xs"
          revision={{
            id: revision.id,
            status: revision.status,
            isStale: revision.isStale,
            notifiedAt: revision.notifiedAt,
            notificationFileUrl: revision.notificationFileUrl,
            notificationRecordPending: revision.notificationRecordPending,
            letterToFile: revision.letterToFile,
            effectWithoutDemand: revision.effectWithoutDemand,
            notificationUncertain: revision.notificationUncertain,
            lastAcceptedSendAt: revision.lastAcceptedSendAt,
            effectiveDate: revision.effectiveDate,
            regime: revision.regime,
          }}
        />
        {showLease && (
          <Button variant="ghost" size="sm" className="h-7 text-xs" asChild>
            <Link href={`/baux/${revision.lease.id}`}>Voir le bail</Link>
          </Button>
        )}
      </div>
    </div>
  );
}
