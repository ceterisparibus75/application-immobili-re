"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, FileWarning, Loader2, Receipt, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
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
import {
  getRevisionInvoiceImpact,
  recalculateDraftsForRevision,
  type RevisionInvoiceImpact,
  type RevisionInvoiceImpactItem,
} from "@/actions/revision-invoice-impact";
import { formatCurrency, formatDate } from "@/lib/utils";

/** Factures dont le montant diffère du montant attendu avec le loyer révisé. */
export function changedImpactItems(impact: RevisionInvoiceImpact | null): {
  recalculable: RevisionInvoiceImpactItem[];
  validatedUnsent: RevisionInvoiceImpactItem[];
  toRegularize: RevisionInvoiceImpactItem[];
  total: number;
} {
  const recalculable = impact?.recalculable.filter((i) => i.changed) ?? [];
  const validatedUnsent = impact?.validatedUnsent.filter((i) => i.changed) ?? [];
  const toRegularize = impact?.toRegularize.filter((i) => i.changed) ?? [];
  return { recalculable, validatedUnsent, toRegularize, total: recalculable.length + validatedUnsent.length + toRegularize.length };
}

/**
 * Charge l'impact d'une révision validée sur la facturation. Retourne
 * l'impact s'il y a au moins une facture à reprendre (sinon null).
 */
export async function loadChangedRevisionImpact(
  societyId: string,
  revisionId: string,
): Promise<RevisionInvoiceImpact | null> {
  const result = await getRevisionInvoiceImpact(societyId, revisionId);
  if (!result.success || !result.data) return null;
  return changedImpactItems(result.data).total > 0 ? result.data : null;
}

function periodLabel(item: RevisionInvoiceImpactItem): string {
  if (!item.periodStart) return "—";
  return item.periodEnd ? `${formatDate(item.periodStart)} → ${formatDate(item.periodEnd)}` : formatDate(item.periodStart);
}

function signed(amount: number | null): string {
  if (amount === null) return "—";
  return `${amount >= 0 ? "+" : ""}${formatCurrency(amount)}`;
}

function InvoiceLink({ item }: { item: RevisionInvoiceImpactItem }) {
  return (
    <Link
      href={`/facturation/${item.invoiceId}`}
      className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
    >
      {item.invoiceNumber ?? "Brouillon"}
      <ExternalLink className="h-3 w-3" />
    </Link>
  );
}

function Amounts({ item }: { item: RevisionInvoiceImpactItem }) {
  return (
    <div className="text-right text-xs tabular-nums">
      <p className="text-muted-foreground">
        {formatCurrency(item.currentTotalTTC)} → <span className="font-medium text-foreground">{item.expectedTotalTTC !== null ? formatCurrency(item.expectedTotalTTC) : "—"}</span>
      </p>
      <p className="font-medium">Écart {signed(item.differenceTTC)} TTC</p>
    </div>
  );
}

/**
 * Impact d'une révision validée sur les appels de loyer déjà générés :
 *  - brouillons : cochés par défaut, recalculables en un clic ;
 *  - factures validées non envoyées : à annuler par avoir puis régénérer ;
 *  - factures émises : à régulariser manuellement (écart affiché).
 * Exporté pour la fiche bail, /baux/revisions (historique et suivi).
 */
export function RevisionInvoiceImpactDialog({
  societyId,
  impact,
  open,
  onOpenChange,
  onRecalculated,
}: {
  societyId: string;
  impact: RevisionInvoiceImpact | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Appelé après un recalcul (défaut : router.refresh()) */
  onRecalculated?: () => void;
}) {
  const router = useRouter();
  const [current, setCurrent] = useState<RevisionInvoiceImpact | null>(impact);
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(changedImpactItems(impact).recalculable.map((i) => i.invoiceId)),
  );
  const [running, setRunning] = useState(false);

  // Nouvel impact transmis par le parent (autre révision) : réinitialise l'état.
  const [lastImpact, setLastImpact] = useState(impact);
  if (impact !== lastImpact) {
    setLastImpact(impact);
    setCurrent(impact);
    setSelected(new Set(changedImpactItems(impact).recalculable.map((i) => i.invoiceId)));
  }

  const changed = changedImpactItems(current);

  async function handleRecalculate() {
    if (!current || selected.size === 0) return;
    setRunning(true);
    const result = await recalculateDraftsForRevision(societyId, current.revisionId, [...selected]);
    if (!result.success || !result.data) {
      setRunning(false);
      toast.error(result.error ?? "Recalcul impossible");
      return;
    }
    const { updated, skipped } = result.data;
    if (updated.length > 0) toast.success(`${updated.length} brouillon${updated.length > 1 ? "s" : ""} recalculé${updated.length > 1 ? "s" : ""}`);
    if (skipped.length > 0) toast.warning(`${skipped.length} facture${skipped.length > 1 ? "s" : ""} ignorée${skipped.length > 1 ? "s" : ""} : ${skipped[0].reason}`);
    const refreshed = await getRevisionInvoiceImpact(societyId, current.revisionId);
    setRunning(false);
    if (refreshed.success && refreshed.data) {
      setCurrent(refreshed.data);
      setSelected(new Set(changedImpactItems(refreshed.data).recalculable.map((i) => i.invoiceId)));
    }
    if (onRecalculated) onRecalculated();
    else router.refresh();
  }

  function toggle(id: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Receipt className="h-4 w-4" />
            Impact sur la facturation
          </DialogTitle>
          <DialogDescription>
            {current
              ? `Loyer révisé de ${formatCurrency(current.previousRentHT)} à ${formatCurrency(current.newRentHT)} HT à compter du ${formatDate(current.effectiveDate)}. Les appels de loyer déjà générés pour cette période ne sont pas modifiés automatiquement.`
              : "Impact indisponible."}
          </DialogDescription>
        </DialogHeader>

        {current && changed.total === 0 && (
          <p className="text-sm text-muted-foreground">
            Aucune facture à reprendre : les appels de loyer générés correspondent déjà au loyer révisé.
          </p>
        )}

        {changed.recalculable.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Brouillons à recalculer ({changed.recalculable.length})</h3>
            <p className="text-xs text-muted-foreground">
              Les lignes des brouillons cochés sont régénérées avec le loyer révisé (dates et période conservées).
            </p>
            <ul className="divide-y rounded-md border">
              {changed.recalculable.map((item) => (
                <li key={item.invoiceId} className="flex items-start gap-3 p-3">
                  <Checkbox
                    id={`impact-${item.invoiceId}`}
                    checked={selected.has(item.invoiceId)}
                    onCheckedChange={(v) => toggle(item.invoiceId, v === true)}
                    className="mt-0.5"
                    aria-label={`Recalculer le brouillon ${periodLabel(item)}`}
                  />
                  <label htmlFor={`impact-${item.invoiceId}`} className="min-w-0 flex-1 cursor-pointer">
                    <span className="block text-sm">{periodLabel(item)}</span>
                    <InvoiceLink item={item} />
                  </label>
                  <Amounts item={item} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {changed.validatedUnsent.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Factures validées non envoyées ({changed.validatedUnsent.length})</h3>
            <p className="text-xs text-muted-foreground">
              Numérotées et comptabilisées : elles ne peuvent plus être modifiées. Annulez-les par un avoir puis
              générez un nouvel appel de loyer avec le loyer révisé.
            </p>
            <ul className="divide-y rounded-md border">
              {changed.validatedUnsent.map((item) => (
                <li key={item.invoiceId} className="flex items-start justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <span className="block text-sm">{periodLabel(item)}</span>
                    <InvoiceLink item={item} />
                  </div>
                  <Amounts item={item} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {changed.toRegularize.length > 0 && (
          <section className="space-y-2">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <FileWarning className="h-4 w-4 text-amber-600" />
              Factures émises à régulariser manuellement ({changed.toRegularize.length})
            </h3>
            <p className="text-xs text-muted-foreground">
              Déjà envoyées au locataire : pas d&apos;appel rétroactif. Régularisez l&apos;écart par un avoir et une
              nouvelle facture, ou par un rappel sur une prochaine échéance.
            </p>
            <ul className="divide-y rounded-md border">
              {changed.toRegularize.map((item) => (
                <li key={item.invoiceId} className="flex items-start justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <span className="block text-sm">{periodLabel(item)}</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <InvoiceLink item={item} />
                      {item.sentAt && (
                        <Badge variant="outline" className="text-[10px]">
                          envoyée le {formatDate(item.sentAt)}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <Amounts item={item} />
                </li>
              ))}
            </ul>
          </section>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Fermer
          </Button>
          {changed.recalculable.length > 0 && (
            <Button onClick={handleRecalculate} disabled={running || selected.size === 0} className="gap-1.5">
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Recalculer les brouillons ({selected.size})
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
