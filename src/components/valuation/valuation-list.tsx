"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { ValuationStatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatCurrency, formatDate } from "@/lib/utils";
import { BarChart3, ChevronRight, Trash2 } from "lucide-react";
import Link from "next/link";
import { deleteValuation } from "@/actions/valuation";
import { toast } from "sonner";
import { useTransition } from "react";

interface ValuationListItem {
  id: string;
  valuationDate: Date;
  status: string;
  estimatedValueMid: number | null;
  pricePerSqm: number | null;
  _count: {
    aiAnalyses: number;
    expertReports: number;
    comparableSales: number;
  };
}

export function ValuationList({
  valuations,
  buildingId,
  societyId,
}: {
  valuations: ValuationListItem[];
  buildingId: string;
  societyId: string;
}) {
  const [isPending, startTransition] = useTransition();

  const confirm = useConfirm();
  async function handleDelete(valuationId: string) {
    if (!(await confirm({ title: "Supprimer cette évaluation ?", description: "Toutes ses données associées seront supprimées.", confirmLabel: "Supprimer", destructive: true }))) return;
    startTransition(async () => {
      const result = await deleteValuation(societyId, valuationId);
      if (result.success) {
        toast.success("Évaluation supprimée");
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  if (valuations.length === 0) {
    return (
      <div className="bg-card rounded-xl shadow-brand py-12 text-center">
        <BarChart3 className="mx-auto h-12 w-12 text-muted-foreground/40" />
        <p className="mt-4 text-sm text-[var(--color-brand-deep)]">Aucun avis de valeur pour cet immeuble.</p>
        <p className="text-xs text-muted-foreground">Cliquez sur &quot;Nouvel avis de valeur&quot; pour commencer.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {valuations.map((v) => (
        <Card key={v.id} className="border-0 shadow-brand bg-card rounded-xl hover:shadow-brand-lg transition-shadow">
          <CardContent className="pt-5 pb-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-4">
                <div>
                  <div className="flex items-center gap-2.5 mb-1">
                    <p className="text-sm font-semibold text-[var(--color-brand-deep)]">
                      Avis du {formatDate(v.valuationDate)}
                    </p>
                    <ValuationStatusBadge status={v.status} className="text-xs font-medium" />
                  </div>
                  <div className="flex items-center gap-4 text-xs text-muted-foreground">
                    {v.estimatedValueMid && (
                      <span>
                        Valeur : <span className="font-semibold text-[var(--color-brand-deep)] tabular-nums">{formatCurrency(v.estimatedValueMid)}</span>
                      </span>
                    )}
                    {v.pricePerSqm && (
                      <span className="tabular-nums">{Math.round(v.pricePerSqm)} €/m²</span>
                    )}
                    <span>{v._count.aiAnalyses} analyse(s) IA</span>
                    <span>{v._count.expertReports} rapport(s)</span>
                    <span>{v._count.comparableSales} comparable(s)</span>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Button aria-label="Supprimer l'avis de valeur"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-danger"
                  onClick={() => handleDelete(v.id)}
                  disabled={isPending}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
                <Button asChild aria-label="Suivant" variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-[var(--color-brand-blue)]">
                  <Link href={`/patrimoine/immeubles/${buildingId}/valorisation/${v.id}`}>
                    <ChevronRight className="h-4 w-4" />
                  </Link>
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
