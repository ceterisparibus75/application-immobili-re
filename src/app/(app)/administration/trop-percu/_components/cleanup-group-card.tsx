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
import { OVERPAYMENT_EFFECT_LABELS, type OverpaymentEffectStatus } from "@/lib/labels/overpayment-effect";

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
  count: number;
  /** Nombre réel de lignes éligibles (peut dépasser les lignes affichées). */
  totalCount: number;
  deletableCount: number;
  deletableCredited: number;
  adjustments: Adjustment[];
}

const plural = (n: number, singular: string, pluralForm: string) => (n > 1 ? pluralForm : singular);

function deletionToast(data: { deleted: number; requested: number; refused: number }) {
  const { deleted, requested, refused } = data;
  const vanished = Math.max(0, requested - deleted - refused);
  const parts = [`${deleted} ${plural(deleted, "ajustement supprimé", "ajustements supprimés")}`];
  if (refused > 0) {
    parts.push(
      `${refused} ${plural(refused, "écarté : sa suppression ferait", "écartés : leur suppression ferait")} perdre un crédit réel`,
    );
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
  totalCount,
  deletableCount,
  deletableCredited,
  adjustments,
}: Props) {
  const hidden = Math.max(0, totalCount - count);
  const blocked = count - deletableCount;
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
        deletionToast(r.data ?? { deleted: 0, requested: ids.length, refused: 0 });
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
    if (blocked > 0) {
      notes.push(`${blocked} ${plural(blocked, "ligne affichée porte", "lignes affichées portent")} un crédit réel et ${plural(blocked, "est conservée", "sont conservées")}.`);
    }
    if (hidden > 0) {
      notes.push(`${hidden} ${plural(hidden, "autre ajustement, non affiché, n'est", "autres ajustements, non affichés, ne sont")} pas concerné${hidden > 1 ? "s" : ""} : ${plural(hidden, "il apparaîtra", "ils apparaîtront")} après suppression des lignes affichées.`);
    }
    const ok = await confirm({
      title: n > 1
        ? `Supprimer les ${n} ajustements supprimables affichés de « ${societyName} » (crédit ${formatCurrency(deletableCredited)}) ?`
        : `Supprimer l'ajustement supprimable affiché de « ${societyName} » (crédit ${formatCurrency(deletableCredited)}) ?`,
      description: notes.join(" "),
      confirmLabel: n > 1 ? "Supprimer les lignes" : "Supprimer la ligne",
      destructive: true,
    });
    if (ok) run(ids);
  }

  const allSelected = deletableIds.length > 0 && selectedIds.length === deletableIds.length;
  const deleteAllLabel = deletableCount > 1
    ? `Supprimer les ${deletableCount} ajustements supprimables`
    : "Supprimer l'ajustement supprimable";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-3 text-base">
          <div className="flex flex-wrap items-center gap-2">
            <span>{societyName}</span>
            <Badge variant="outline">{totalCount} à examiner</Badge>
            <span className="text-sm text-muted-foreground">
              — {deletableCount} {plural(deletableCount, "supprimable", "supprimables")} ({formatCurrency(deletableCredited)})
              {blocked > 0 && `, ${blocked} ${plural(blocked, "crédit réel conservé", "crédits réels conservés")}`}
              {hidden > 0 && `, ${hidden} non ${plural(hidden, "affiché", "affichés")}`}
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
              disabled={isPending || deletableCount === 0}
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
        </CardContent>
      )}
    </Card>
  );
}
