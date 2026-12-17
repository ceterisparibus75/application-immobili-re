"use client";

// Historique des comptes rendus d'agence (relecture R17) : un compte rendu non
// rapproché peut être complété et confirmé, ou supprimé, depuis l'historique ;
// un champ non lu par l'IA s'affiche « Non lu », jamais sa valeur de remplacement.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useSociety } from "@/providers/society-provider";
import { deleteManagementReport } from "@/actions/management-report";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCurrency, formatDate } from "@/lib/utils";
import { CRGReviewPanel, type CRGAnalysis } from "./crg-review-panel";

export type CRGHistoryRow = CRGAnalysis & { isReconciled: boolean; createdAt: string };

const UNKNOWN = "Non lu";

export function CRGHistory({ rows }: { rows: CRGHistoryRow[] }) {
  const { activeSociety } = useSociety();
  const router = useRouter();
  const confirm = useConfirm();
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const opened = rows.find((r) => r.id === openId && !r.isReconciled) ?? null;

  async function handleDelete(id: string) {
    const societyId = activeSociety?.id;
    if (!societyId) return;
    const ok = await confirm({
      title: "Supprimer ce compte rendu ?",
      description: "Le compte rendu non rapproché et ses valeurs saisies seront supprimés. Aucune facture n'a été créée.",
      confirmLabel: "Supprimer",
      destructive: true,
    });
    if (!ok) return;
    setError(null);
    startTransition(async () => {
      const result = await deleteManagementReport(societyId, id);
      if (!result.success) {
        setError(result.error ?? "Erreur lors de la suppression");
        return;
      }
      if (openId === id) setOpenId(null);
      router.refresh();
    });
  }

  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">Aucun compte rendu de gestion pour ce bail.</p>;
  }

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="rounded-md border border-danger-border bg-danger-soft p-3">
          <p className="text-sm text-danger">{error}</p>
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Période</TableHead>
            <TableHead className="text-right">Loyer brut</TableHead>
            <TableHead className="text-right">Honoraires</TableHead>
            <TableHead className="text-right">Virement net</TableHead>
            <TableHead>Statut</TableHead>
            <TableHead>Date</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const missing = new Set<string>(row.isReconciled ? [] : row.missingFields);
            const fmt = (d: string) =>
              new Date(d).toLocaleDateString("fr-FR", { month: "short", year: "2-digit", timeZone: "UTC" });
            const periodLabel =
              missing.has("periodStart") || missing.has("periodEnd")
                ? UNKNOWN
                : `${fmt(row.report.periodStart)} - ${fmt(row.report.periodEnd)}`;
            const amount = (field: "grossRent" | "feeAmountTTC" | "netTransfer") => {
              if (missing.has(field)) return UNKNOWN;
              const value = row.report[field];
              // Virement négatif : somme due à l'agence (décision du 17/12/2026).
              if (field === "netTransfer" && value < 0) return `Dû à l'agence : ${formatCurrency(-value)}`;
              return formatCurrency(value);
            };
            return (
              <TableRow key={row.id}>
                <TableCell className="font-medium">{periodLabel}</TableCell>
                <TableCell className="text-right">{amount("grossRent")}</TableCell>
                <TableCell className="text-right">{amount("feeAmountTTC")}</TableCell>
                <TableCell className="text-right font-medium">{amount("netTransfer")}</TableCell>
                <TableCell>
                  {row.isReconciled ? (
                    <Badge variant="success">
                      {row.report.netTransfer > 0 ? "Rapproché" : "Rapproché sans règlement"}
                    </Badge>
                  ) : (
                    <Badge variant="outline">En attente</Badge>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">{formatDate(row.createdAt)}</TableCell>
                <TableCell className="text-right">
                  {!row.isReconciled && (
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setOpenId(openId === row.id ? null : row.id)}
                        aria-expanded={openId === row.id}
                      >
                        Compléter / confirmer
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        disabled={isPending}
                        onClick={() => handleDelete(row.id)}
                      >
                        Supprimer
                      </Button>
                    </div>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {opened && (
        <CRGReviewPanel
          key={opened.id}
          analysis={opened}
          onClose={() => setOpenId(null)}
          onConfirmed={() => setOpenId(null)}
        />
      )}
    </div>
  );
}
