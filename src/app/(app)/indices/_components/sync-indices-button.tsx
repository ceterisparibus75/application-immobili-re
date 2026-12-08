"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { acceptInseeAnomaly, syncInseeIndices } from "@/actions/insee-index";
import type { InseeAnomaly } from "@/lib/insee-sync";
import { formatDateTime } from "@/lib/utils";

interface SyncIndicesButtonProps {
  societyId: string;
  indexTypes: string[];
  variant?: "default" | "outline" | "ghost";
  size?: "default" | "sm" | "lg";
  className?: string;
  /** Anomalies non résolues de la dernière synchronisation (administrateurs) */
  lastAnomalies?: InseeAnomaly[];
  /** Date de la dernière synchronisation manuelle */
  lastSyncAt?: string | null;
  /** SUPER_ADMIN uniquement : peut forcer l'acceptation d'une valeur (indices communs à toutes les sociétés) */
  canForceAnomalies?: boolean;
}

const KIND_LABELS: Record<InseeAnomaly["kind"], string> = {
  REVISED_VALUE: "Valeur corrigée par l'INSEE",
  QUARTERLY_JUMP: "Variation trimestrielle > 10 %",
};

const anomalyKey = (a: InseeAnomaly) => `${a.indexType}-${a.year}-${a.quarter}`;

export function SyncIndicesButton({
  societyId,
  indexTypes,
  variant = "outline",
  size = "sm",
  className,
  lastAnomalies = [],
  lastSyncAt = null,
  canForceAnomalies = false,
}: SyncIndicesButtonProps) {
  const router = useRouter();
  const [syncing, setSyncing] = useState(false);
  // Anomalies de la synchro faite dans cette session, sinon celles de la dernière synchro.
  const [freshAnomalies, setFreshAnomalies] = useState<InseeAnomaly[] | null>(null);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [listOpen, setListOpen] = useState(false);
  const [confirming, setConfirming] = useState<InseeAnomaly | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [accepting, setAccepting] = useState(false);

  const anomalies = (freshAnomalies ?? lastAnomalies).filter((a) => !accepted.has(anomalyKey(a)));
  const showAnomalies = canForceAnomalies && anomalies.length > 0;

  async function handleSync() {
    setSyncing(true);
    const result = await syncInseeIndices(societyId, indexTypes);
    setSyncing(false);

    if (result.success) {
      const totalSynced = Object.values(result.data!.synced).reduce((a, b) => a + b, 0);
      const errorCount = result.data!.errors.length;

      if (totalSynced > 0) {
        toast.success(
          `${totalSynced} valeur${totalSynced > 1 ? "s" : ""} synchronisée${totalSynced > 1 ? "s" : ""} depuis l'INSEE`,
        );
      }
      if (errorCount > 0) {
        toast.error(result.data!.errors.join("\n"));
      }
      const syncAnomalies = result.data!.anomalies;
      setFreshAnomalies(syncAnomalies);
      setAccepted(new Set());
      if (syncAnomalies.length > 0) {
        if (canForceAnomalies) {
          setListOpen(true);
        } else {
          toast.warning(
            `${syncAnomalies.length} valeur${syncAnomalies.length > 1 ? "s" : ""} INSEE non appliquée${syncAnomalies.length > 1 ? "s" : ""} (contrôle de vraisemblance) :\n` +
              syncAnomalies.map((a) => `${a.indexType} T${a.quarter} ${a.year} — ${a.message}`).join("\n"),
          );
        }
      }
      if (totalSynced === 0 && errorCount === 0 && syncAnomalies.length === 0) {
        toast.info("Les indices sont déjà à jour");
      }
      router.refresh();
    } else {
      toast.error(result.error ?? "Erreur de synchronisation");
    }
  }

  function openConfirm(anomaly: InseeAnomaly) {
    setConfirmed(false);
    setConfirming(anomaly);
    setListOpen(false);
  }

  async function handleAccept() {
    if (!confirming || !confirmed) return;
    setAccepting(true);
    const result = await acceptInseeAnomaly(societyId, {
      indexType: confirming.indexType,
      year: confirming.year,
      quarter: confirming.quarter,
      receivedValue: confirming.receivedValue,
      confirmed: true,
    });
    setAccepting(false);
    if (result.success) {
      toast.success(
        `${confirming.indexType} T${confirming.quarter} ${confirming.year} : valeur ${confirming.receivedValue} enregistrée`,
      );
      setAccepted((prev) => new Set(prev).add(anomalyKey(confirming)));
      setConfirming(null);
      router.refresh();
    } else {
      toast.error(result.error ?? "Acceptation impossible");
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {showAnomalies && (
          <Button
            variant="outline"
            size={size}
            onClick={() => setListOpen(true)}
            className="border-amber-300 text-amber-800 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/30"
          >
            <AlertTriangle className="h-4 w-4" />
            <span className="ml-1.5">
              {anomalies.length} anomalie{anomalies.length > 1 ? "s" : ""} INSEE
            </span>
          </Button>
        )}
        <Button variant={variant} size={size} onClick={handleSync} disabled={syncing} className={className}>
          {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          <span className="ml-1.5">{syncing ? "Synchronisation…" : "Synchroniser les indices"}</span>
        </Button>
      </div>

      {canForceAnomalies && (
        <Dialog open={listOpen} onOpenChange={setListOpen}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>Anomalies de la dernière synchronisation</DialogTitle>
              <DialogDescription>
                {freshAnomalies === null && lastSyncAt ? `Synchronisation du ${formatDateTime(lastSyncAt)}. ` : ""}
                Ces valeurs reçues de l&apos;INSEE n&apos;ont pas été appliquées par le contrôle de vraisemblance. Vérifiez
                la valeur publiée sur insee.fr avant de forcer son acceptation.
              </DialogDescription>
            </DialogHeader>
            {anomalies.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aucune anomalie en attente.</p>
            ) : (
              <ul className="divide-y rounded-lg border text-sm">
                {anomalies.map((a) => (
                  <li key={anomalyKey(a)} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-medium">
                        {a.indexType} T{a.quarter} {a.year}
                        <span className="ml-2 text-xs font-normal text-muted-foreground">{KIND_LABELS[a.kind]}</span>
                      </p>
                      <p className="tabular-nums text-xs">
                        {a.storedValue !== null ? (
                          <>
                            Enregistrée <strong>{a.storedValue}</strong> → reçue <strong>{a.receivedValue}</strong>
                          </>
                        ) : (
                          <>
                            Reçue <strong>{a.receivedValue}</strong> (non enregistrée)
                          </>
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">{a.message}</p>
                    </div>
                    <Button size="sm" variant="outline" className="shrink-0 gap-1" onClick={() => openConfirm(a)}>
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Forcer l&apos;acceptation
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setListOpen(false)}>
                Fermer
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <Dialog open={confirming !== null} onOpenChange={(open) => !open && !accepting && setConfirming(null)}>
        <DialogContent className="sm:max-w-md">
          {confirming && (
            <>
              <DialogHeader>
                <DialogTitle>
                  Accepter {confirming.indexType} T{confirming.quarter} {confirming.year} = {confirming.receivedValue} ?
                </DialogTitle>
                <DialogDescription>
                  {confirming.storedValue !== null
                    ? `La valeur enregistrée (${confirming.storedValue}) sera remplacée par ${confirming.receivedValue}.`
                    : `La valeur ${confirming.receivedValue} sera enregistrée malgré une variation trimestrielle supérieure à 10 %.`}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3 text-sm">
                <p className="rounded-md border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/20 dark:text-amber-300">
                  Les indices INSEE sont communs à toutes les sociétés : les prochaines révisions calculées sur ce trimestre
                  utiliseront cette valeur. Les révisions déjà validées ne sont pas modifiées. L&apos;opération est tracée
                  dans le journal d&apos;audit.
                </p>
                <label className="flex items-start gap-2">
                  <Checkbox
                    checked={confirmed}
                    onCheckedChange={(v) => setConfirmed(v === true)}
                    aria-label="Confirmer la valeur publiée par l'INSEE"
                    className="mt-0.5"
                  />
                  <span>
                    J&apos;ai vérifié que l&apos;INSEE publie bien {confirming.receivedValue} pour {confirming.indexType} T
                    {confirming.quarter} {confirming.year}.
                  </span>
                </label>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirming(null)} disabled={accepting}>
                  Annuler
                </Button>
                <Button onClick={handleAccept} disabled={!confirmed || accepting}>
                  {accepting && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
                  Accepter la valeur
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
