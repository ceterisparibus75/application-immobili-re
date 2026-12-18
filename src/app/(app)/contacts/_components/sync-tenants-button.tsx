"use client";

import { useRef, useState } from "react";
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
import { RefreshCw, Loader2, Check } from "lucide-react";
import {
  syncTenantsToContacts,
  type PendingContactDeactivation,
  type PendingContactOverwrite,
  type SyncTenantsToContactsResult,
} from "@/actions/tenant-mutations";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

/** Nombre de fiches retirées nommées dans la boîte (les suivantes sont comptées). */
const MAX_REMOVALS_LISTED = 8;

function display(value: string | null): string {
  return value === null ? "(vide)" : `« ${value} »`;
}

type Review = {
  overwrites: PendingContactOverwrite[];
  deactivations: PendingContactDeactivation[];
  creations: number;
  /** Deuxième annonce : des fiches ont changé depuis la première (D3). */
  changed: boolean;
};

type Totals = Pick<SyncTenantsToContactsResult, "created" | "replaced" | "kept" | "deactivated"> & {
  aligned: number;
  /** Fiches cochées dont le locataire a été fusionné ou archivé entre-temps. */
  noLongerLinked: string[];
};

const ZERO: Totals = { created: 0, replaced: 0, kept: 0, deactivated: 0, aligned: 0, noLongerLinked: [] };

function addTotals(totals: Totals, data: SyncTenantsToContactsResult): Totals {
  return {
    created: totals.created + data.created,
    replaced: totals.replaced + data.replaced,
    // Toutes les fiches gardées sont renvoyées à chaque réponse : le serveur
    // donne le total, à ne pas additionner d'une réponse à l'autre.
    kept: data.kept,
    deactivated: totals.deactivated + data.deactivated,
    aligned: totals.aligned + (data.updated - data.replaced),
    noLongerLinked: [...totals.noLongerLinked, ...(data.noLongerLinked ?? []).map((c) => c.name)],
  };
}

function s(count: number): string {
  return count > 1 ? "s" : "";
}

/** Bilan affiché après la synchronisation. Null : rien n'a changé. */
function syncSummaryText(t: Totals): string | null {
  const parts = [
    t.created > 0 ? `${t.created} fiche${s(t.created)} créée${s(t.created)}` : null,
    t.replaced > 0 ? `${t.replaced} remplacée${s(t.replaced)}` : null,
    t.aligned > 0 ? `${t.aligned} mise${s(t.aligned)} à jour` : null,
    t.kept > 0 ? `${t.kept} gardée${s(t.kept)} telle${s(t.kept)} quelle${s(t.kept)}` : null,
    t.deactivated > 0
      ? `${t.deactivated} retirée${s(t.deactivated)} de l'annuaire (locataire${s(t.deactivated)} archivé${s(t.deactivated)})`
      : null,
    t.noLongerLinked.length > 0
      ? `${t.noLongerLinked.length} fiche${s(t.noLongerLinked.length)} cochée${s(t.noLongerLinked.length)} non modifiée${s(t.noLongerLinked.length)} car plus liée${s(t.noLongerLinked.length)} à un locataire actif (fusionné ou archivé entre-temps) : ${t.noLongerLinked.join(", ")}`
      : null,
  ].filter((p): p is string => p !== null);
  return parts.length === 0 ? null : parts.join(", ");
}

/**
 * Boîte de synchronisation fiche par fiche (décisions D2 et D3 du 17/12/2026) :
 * chaque fiche divergente a sa case « Remplacer » (valeurs actuelles, puis
 * nouvelles) ; créations et retraits annoncés se font dans tous les cas.
 */
function SyncReviewDialog({
  review,
  onConfirm,
  onCancel,
}: {
  review: Review;
  onConfirm: (checked: Set<string>) => void;
  onCancel: () => void;
}) {
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const { overwrites, deactivations, creations } = review;
  const removalsListed = deactivations.slice(0, MAX_REMOVALS_LISTED);
  const removalsRest = deactivations.length - removalsListed.length;

  function toggle(contactId: string, value: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (value) next.add(contactId);
      else next.delete(contactId);
      return next;
    });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {review.changed ? "Des fiches ont changé depuis l'annonce" : "Synchroniser les locataires avec l'annuaire"}
          </DialogTitle>
          <DialogDescription>
            {review.changed
              ? "Rien n'a été remplacé ni retiré pour les fiches ci-dessous : leurs valeurs ont changé, ou elles sont apparues depuis l'annonce. Vérifiez-les puis confirmez à nouveau."
              : "Vérifiez ce que la synchronisation va faire. Seules les fiches cochées « Remplacer » prennent les valeurs du locataire ; les autres sont gardées telles quelles."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          {(creations > 0 || deactivations.length > 0) && (
            <div className="space-y-1">
              <p className="font-medium">Fait dans tous les cas</p>
              {creations > 0 && (
                <p>
                  {creations} fiche{s(creations)} d&apos;annuaire créée{s(creations)} pour les locataires qui n&apos;en ont pas.
                </p>
              )}
              {deactivations.length > 0 && (
                <p>
                  {deactivations.length > 1
                    ? `${deactivations.length} fiches de locataires archivés ou fusionnés retirées de l'annuaire`
                    : "Une fiche de locataire archivé ou fusionné retirée de l'annuaire"}{" "}
                  (conservée{s(deactivations.length)}, avec {deactivations.length > 1 ? "leurs" : "ses"} notes, mais plus affichée{s(deactivations.length)} dans la liste des contacts) :{" "}
                  {removalsListed.map((d) => d.name).join(", ")}
                  {removalsRest > 0 ? ` et ${removalsRest} autre${s(removalsRest)}` : ""}.
                </p>
              )}
            </div>
          )}

          {overwrites.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="font-medium">
                  {overwrites.length > 1
                    ? `${overwrites.length} fiches ont des valeurs différentes de celles du locataire`
                    : "Une fiche a des valeurs différentes de celles du locataire"}
                </p>
                {overwrites.length > 1 && (
                  <span className="flex gap-1">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setChecked(new Set(overwrites.map((o) => o.contactId)))}>
                      Tout cocher
                    </Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setChecked(new Set())}>
                      Tout décocher
                    </Button>
                  </span>
                )}
              </div>
              <ul className="space-y-2">
                {overwrites.map((item) => {
                  const id = `remplacer-${item.contactId}`;
                  return (
                    <li key={item.contactId} className="rounded-md border border-border/60 p-3">
                      <div className="flex items-center gap-2">
                        <Checkbox
                          id={id}
                          checked={checked.has(item.contactId)}
                          onCheckedChange={(value) => toggle(item.contactId, value === true)}
                          aria-label={`Remplacer les valeurs de la fiche ${item.name}`}
                        />
                        <label htmlFor={id} className="cursor-pointer">
                          Remplacer : <span className="font-medium">{item.name}</span>
                        </label>
                      </div>
                      <ul className="mt-2 space-y-0.5 pl-6 text-muted-foreground">
                        {item.fields.map((f) => (
                          <li key={f.field}>
                            {f.label} : {display(f.current)} → {display(f.next)}
                          </li>
                        ))}
                      </ul>
                    </li>
                  );
                })}
              </ul>
              <p className="text-xs text-muted-foreground">
                Valeur actuelle de la fiche d&apos;annuaire, puis valeur du locataire. Pour garder durablement une
                valeur, modifiez plutôt la fiche du locataire : la fiche d&apos;annuaire reprend ses valeurs.
              </p>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Annuler
          </Button>
          <Button type="button" onClick={() => onConfirm(checked)}>
            {checked.size > 0
              ? `Synchroniser et remplacer ${checked.size} fiche${s(checked.size)}`
              : "Synchroniser"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SyncTenantsButton({ societyId }: { societyId: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  // Fiches gardées lors des annonces précédentes (renvoyées à chaque réponse).
  const keptRef = useRef<Set<string>>(new Set());
  const totalsRef = useRef<Totals>(ZERO);

  function finish() {
    setDone(true);
    const text = syncSummaryText(totalsRef.current);
    if (text) toast.success(text);
    else toast.info("Tous les locataires sont déjà synchronisés");
    router.refresh();
  }

  async function handleSync() {
    keptRef.current = new Set();
    totalsRef.current = ZERO;
    setLoading(true);
    const result = await syncTenantsToContacts(societyId);
    setLoading(false);
    if (!result.success || !result.data) {
      toast.error(result.error ?? "Erreur lors de la synchronisation");
      return;
    }
    const data = result.data;
    if (data.pendingOverwrites.length > 0 || data.pendingDeactivations.length > 0) {
      // Rien n'a été écrit : chaque fiche est annoncée (D2).
      setReview({
        overwrites: data.pendingOverwrites,
        deactivations: data.pendingDeactivations,
        creations: data.pendingCreations,
        changed: false,
      });
      return;
    }
    totalsRef.current = addTotals(totalsRef.current, data);
    finish();
  }

  async function handleConfirm(current: Review, checked: Set<string>) {
    setReview(null);
    for (const item of current.overwrites) {
      if (!checked.has(item.contactId)) keptRef.current.add(item.contactId);
    }
    setLoading(true);
    const result = await syncTenantsToContacts(societyId, {
      confirmation: {
        // Les valeurs annoncées sont renvoyées telles quelles : le serveur ne
        // remplace que si elles n'ont pas changé (D3).
        replace: current.overwrites
          .filter((o) => checked.has(o.contactId))
          .map((o) => ({
            contactId: o.contactId,
            fields: o.fields.map(({ field, current: before, next }) => ({ field, current: before, next })),
          })),
        keep: [...keptRef.current],
        deactivate: current.deactivations.map((d) => d.contactId),
      },
    });
    setLoading(false);
    if (!result.success || !result.data) {
      toast.error(result.error ?? "Erreur lors de la synchronisation");
      router.refresh();
      return;
    }
    totalsRef.current = addTotals(totalsRef.current, result.data);
    if (result.data.changedSinceAnnouncement) {
      setReview({
        overwrites: result.data.pendingOverwrites,
        deactivations: result.data.pendingDeactivations,
        creations: 0,
        changed: true,
      });
      return;
    }
    finish();
  }

  function handleCancel(current: Review) {
    setReview(null);
    if (!current.changed) {
      toast.info("Synchronisation annulée : aucune fiche n'a été modifiée");
      return;
    }
    // Deuxième annonce refusée : ce qui a déjà été fait reste fait.
    const text = syncSummaryText(totalsRef.current);
    toast.info(`Les fiches réannoncées n'ont pas été modifiées.${text ? ` Déjà fait : ${text}.` : ""}`);
    router.refresh();
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => void handleSync()}
        disabled={loading || done || review !== null}
        className="rounded-lg border-border/60 gap-1.5"
      >
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : done ? (
          <Check className="h-3.5 w-3.5 text-success" />
        ) : (
          <RefreshCw className="h-3.5 w-3.5" />
        )}
        {done ? "Synchronisé" : "Synchroniser les locataires"}
      </Button>
      {review && (
        <SyncReviewDialog
          review={review}
          onConfirm={(checked) => void handleConfirm(review, checked)}
          onCancel={() => handleCancel(review)}
        />
      )}
    </>
  );
}
