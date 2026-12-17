"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Loader2, Trash2, ChevronDown, ChevronUp } from "lucide-react";
import { deleteOverpaymentAdjustments } from "@/actions/overpayment-cleanup";
import { formatCurrency } from "@/lib/utils";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  formatOverpaymentRefusals,
  OVERPAYMENT_EFFECT_LABELS,
  type OverpaymentEffectStatus,
} from "@/lib/labels/overpayment-effect";

interface Adjustment {
  id: string;
  tenantId: string;
  tenantName: string;
  amount: number;
  dueDate: string;
  formattedDueDate: string;
  notes: string | null;
  reference: string | null;
  balanceBefore: number;
  balanceAfter: number;
  effect: OverpaymentEffectStatus;
  deletable: boolean;
}

interface Props {
  societyId: string;
  societyName: string;
  /** Lignes supprimables affichées. */
  count: number;
  /** Crédit des lignes supprimables affichées. */
  totalCredited: number;
  /** Nombre réel de lignes éligibles. */
  totalCount: number;
  /** Toutes les lignes supprimables de la société (affichées ou non). */
  deletableCount: number;
  blockedCount: number;
  blockedByReason: Partial<Record<OverpaymentEffectStatus, number>>;
  blockedSample: Adjustment[];
  /** Lignes supprimables affichées. */
  adjustments: Adjustment[];
}

const plural = (n: number, singular: string, pluralForm: string) => (n > 1 ? pluralForm : singular);

type DeletionResult = {
  deleted: number;
  requested: number;
  refused: number;
  refusedByReason: Partial<Record<OverpaymentEffectStatus, number>>;
};

function deletionToast(data: DeletionResult) {
  const { deleted, requested, refused } = data;
  const vanished = Math.max(0, requested - deleted - refused);
  const parts = [`${deleted} ${plural(deleted, "ajustement supprimé", "ajustements supprimés")}`];
  if (refused > 0) {
    parts.push(`${refused} ${plural(refused, "écarté, devenu non supprimable", "écartés, devenus non supprimables")} (${formatOverpaymentRefusals(data.refusedByReason)})`);
  }
  if (vanished > 0) {
    parts.push(`${vanished} ${plural(vanished, "n'existait plus (déjà retiré", "n'existaient plus (déjà retirés")} entre-temps)`);
  }
  const message = parts.join(" ; ") + ".";
  if (refused > 0 || vanished > 0) toast.warning(message);
  else toast.success(message);
}

export function CleanupGroupCard({
  societyId,
  societyName,
  count,
  totalCredited,
  totalCount,
  deletableCount,
  blockedCount,
  blockedByReason,
  blockedSample,
  adjustments,
}: Props) {
  // Lignes supprimables non affichées (au-delà de la limite d'un passage).
  const hidden = Math.max(0, deletableCount - count);
  const [showBlocked, setShowBlocked] = useState(false);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();
  const confirm = useConfirm();
  const deletableIds = adjustments.filter((a) => a.deletable).map((a) => a.id);
  // Seuls les identifiants encore affichés et supprimables comptent (après rechargement).
  const selectedIds = deletableIds.filter((id) => selected.has(id));

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleAll() {
    if (selectedIds.length === deletableIds.length) setSelected(new Set());
    else setSelected(new Set(deletableIds));
  }

  function run(ids: string[]) {
    startTransition(async () => {
      const r = await deleteOverpaymentAdjustments(societyId, ids);
      if (r.success) {
        deletionToast(r.data ?? { deleted: 0, requested: ids.length, refused: 0, refusedByReason: {} });
        setSelected(new Set());
        router.refresh();
      } else {
        toast.error(r.error ?? "Erreur");
      }
    });
  }

  async function handleDeleteSelected() {
    const ids = selectedIds;
    if (ids.length === 0) return;
    const n = ids.length;
    const ok = await confirm({
      title: `Supprimer ${n} ${plural(n, "ajustement", "ajustements")} pour « ${societyName} » ?`,
      description: "Cette action est irréversible. Le contrôle est refait au moment de la suppression : une ligne devenue crédit réel entre-temps est écartée.",
      confirmLabel: "Supprimer",
      destructive: true,
    });
    if (ok) run(ids);
  }

  async function handleDeleteAll() {
    // A592 : seuls les identifiants affichés, supprimables et confirmés sont envoyés.
    const ids = deletableIds;
    if (ids.length === 0) return;
    const n = ids.length;
    const notes = ["Cette action est irréversible."];
    if (blockedCount > 0) {
      notes.push(`${blockedCount} ${plural(blockedCount, "ligne non supprimable est conservée", "lignes non supprimables sont conservées")} (${formatOverpaymentRefusals(blockedByReason)}).`);
    }
    if (hidden > 0) {
      notes.push(`${hidden} autre${hidden > 1 ? "s" : ""} ${plural(hidden, "ligne supprimable, non affichée, n'est", "lignes supprimables, non affichées, ne sont")} pas concernée${hidden > 1 ? "s" : ""} : ${plural(hidden, "elle apparaîtra", "elles apparaîtront")} après suppression des lignes affichées.`);
    }
    const ok = await confirm({
      title: n > 1
        ? `Supprimer les ${n} ajustements supprimables affichés de « ${societyName} » (crédit ${formatCurrency(totalCredited)}) ?`
        : `Supprimer l'ajustement supprimable affiché de « ${societyName} » (crédit ${formatCurrency(totalCredited)}) ?`,
      description: notes.join(" "),
      confirmLabel: n > 1 ? "Supprimer les lignes" : "Supprimer la ligne",
      destructive: true,
    });
    if (ok) run(ids);
  }

  const allSelected = deletableIds.length > 0 && selectedIds.length === deletableIds.length;
  const deleteAllLabel = count > 1
    ? `Supprimer les ${count} ajustements supprimables affichés`
    : "Supprimer l'ajustement supprimable affiché";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-3 text-base">
          <div className="flex flex-wrap items-center gap-2">
            <span>{societyName}</span>
            <Badge variant="outline">{totalCount} à examiner</Badge>
            <span className="text-sm text-muted-foreground">
              — {deletableCount} {plural(deletableCount, "supprimable", "supprimables")}
              {hidden > 0 && ` (${count} ${plural(count, "affichée", "affichées")}, ${formatCurrency(totalCredited)})`}
              {hidden === 0 && count > 0 && ` (${formatCurrency(totalCredited)})`}
              {blockedCount > 0 && ` ; ${blockedCount} non ${plural(blockedCount, "supprimable", "supprimables")} : ${formatOverpaymentRefusals(blockedByReason)}`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setOpen((v) => !v)}
            >
              {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              {open ? "Masquer" : "Détail"}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={handleDeleteAll}
              disabled={isPending || count === 0}
            >
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {deleteAllLabel}
            </Button>
          </div>
        </CardTitle>
      </CardHeader>
      {open && (
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm">
              <Checkbox checked={allSelected} onCheckedChange={toggleAll} disabled={deletableIds.length === 0} />
              <span>Tout sélectionner ({selectedIds.length} / {deletableIds.length} {plural(deletableIds.length, "supprimable", "supprimables")})</span>
            </div>
            <Button
              variant="destructive"
              size="sm"
              onClick={handleDeleteSelected}
              disabled={isPending || selectedIds.length === 0}
            >
              Supprimer la sélection
            </Button>
          </div>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10"></TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Locataire</TableHead>
                  <TableHead className="text-right">Crédit</TableHead>
                  <TableHead className="text-right">Solde avant</TableHead>
                  <TableHead className="text-right">Solde après</TableHead>
                  <TableHead>Effet de la suppression</TableHead>
                  <TableHead>Note</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {adjustments.map((a) => (
                  <TableRow key={a.id} className={a.deletable ? undefined : "bg-muted/30"}>
                    <TableCell>
                      <Checkbox
                        checked={a.deletable && selected.has(a.id)}
                        onCheckedChange={() => toggle(a.id)}
                        disabled={!a.deletable}
                        aria-label={a.deletable ? "Sélectionner" : "Non supprimable"}
                      />
                    </TableCell>
                    <TableCell className="text-sm">{a.formattedDueDate}</TableCell>
                    <TableCell className="text-sm">{a.tenantName}</TableCell>
                    <TableCell className="text-right text-sm font-medium">
                      {formatCurrency(Math.abs(a.amount))}
                    </TableCell>
                    <TableCell className="text-right text-sm">{formatCurrency(a.balanceBefore)}</TableCell>
                    <TableCell className="text-right text-sm">{formatCurrency(a.balanceAfter)}</TableCell>
                    <TableCell className="text-xs">
                      <Badge variant={a.deletable ? "outline" : "destructive"}>
                        {OVERPAYMENT_EFFECT_LABELS[a.effect]}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-sm truncate">
                      {a.notes ?? a.reference ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {blockedCount > 0 && (
            <div className="space-y-2 rounded-md border p-3">
              <button
                type="button"
                className="text-sm font-medium"
                onClick={() => setShowBlocked((v) => !v)}
              >
                {showBlocked ? "▾" : "▸"} Lignes conservées ({blockedCount}) : {formatOverpaymentRefusals(blockedByReason)}
              </button>
              {showBlocked && (
                <div className="overflow-x-auto">
                  <p className="text-xs text-muted-foreground">
                    {blockedSample.length < blockedCount
                      ? `Échantillon de ${blockedSample.length} lignes sur ${blockedCount}. `
                      : ""}
                    Ces lignes ne peuvent pas être supprimées depuis cet écran.
                  </p>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Locataire</TableHead>
                        <TableHead className="text-right">Crédit</TableHead>
                        <TableHead className="text-right">Solde avant</TableHead>
                        <TableHead className="text-right">Solde après</TableHead>
                        <TableHead>Motif</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {blockedSample.map((a) => (
                        <TableRow key={a.id}>
                          <TableCell className="text-sm">{a.formattedDueDate}</TableCell>
                          <TableCell className="text-sm">{a.tenantName}</TableCell>
                          <TableCell className="text-right text-sm">{formatCurrency(Math.abs(a.amount))}</TableCell>
                          <TableCell className="text-right text-sm">{formatCurrency(a.balanceBefore)}</TableCell>
                          <TableCell className="text-right text-sm">{formatCurrency(a.balanceAfter)}</TableCell>
                          <TableCell className="text-xs">
                            <Badge variant="destructive">{OVERPAYMENT_EFFECT_LABELS[a.effect]}</Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}
