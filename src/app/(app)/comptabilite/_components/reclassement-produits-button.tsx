"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { ArrowRightLeft, Loader2 } from "lucide-react";

import {
  createRevenueReclassification,
  previewRevenueReclassification,
} from "@/actions/accounting-reclassification";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatCurrency, formatDate } from "@/lib/utils";

export function ReclassementProduitsButton({ societyId }: { societyId: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [isPending, startTransition] = useTransition();

  function run() {
    startTransition(async () => {
      const preview = await previewRevenueReclassification(societyId);
      if (!preview.success || !preview.data) {
        toast.error(preview.error ?? "Erreur lors de l'aperçu du reclassement");
        return;
      }
      const data = preview.data;

      if (data.alreadyDone) {
        toast.info(
          `Le reclassement a déjà été passé (écriture du ${formatDate(data.alreadyDone.entryDate)}) : rien n'est créé.`
        );
        return;
      }
      const skipped = [
        data.skippedClosedCount > 0
          ? `${data.skippedClosedCount} écriture(s) d'un exercice clôturé`
          : null,
        data.skippedOtherYearCount > 0
          ? `${data.skippedOtherYearCount} écriture(s) d'un autre exercice que l'exercice en cours`
          : null,
        data.skippedAfterCutoffCount > 0
          ? `${data.skippedAfterCutoffCount} facture(s) datée(s) du 14/12/2026 ou après, déjà ventilée(s) par nature`
          : null,
      ].filter(Boolean);
      const ambiguous =
        data.ambiguousInvoices.length > 0
          ? `${data.ambiguousInvoices.length} facture(s) à reprendre à la main, plusieurs lignes portant le même libellé (${data.ambiguousInvoices
              .slice(0, 5)
              .map((invoice) => `${invoice.invoiceNumber ?? "sans numéro"} : ${invoice.labels.join(", ")}`)
              .join(" ; ")}${data.ambiguousInvoices.length > 5 ? "…" : ""})`
          : null;

      if (data.targets.length === 0) {
        toast.info(
          `Aucun produit à reclasser${skipped.length ? ` (écartées : ${skipped.join(", ")})` : ""}.${ambiguous ? ` ${ambiguous}.` : ""}`
        );
        return;
      }

      const ok = await confirm({
        title: "Reclasser les produits par nature ?",
        confirmLabel: "Créer l'écriture",
        description: (
          <span className="block space-y-2 text-sm">
            <span className="block">
              {data.invoiceCount} facture(s) de l&apos;exercice {data.fiscalYear?.year}, datée(s)
              avant le 14/12/2026, ont été
              comptabilisées en 706100 alors que leur nature relève d&apos;un autre compte.
              Une écriture d&apos;opérations diverses datée du jour sera créée en brouillon,
              à faire valider par l&apos;expert-comptable :
            </span>
            <span className="block rounded-md border p-2">
              {data.targets.map((target) => (
                <span key={target.accountCode} className="flex justify-between gap-4">
                  <span>
                    {target.amount > 0 ? "706100 → " : "→ 706100 depuis "}
                    {target.accountCode} {target.accountLabel}
                  </span>
                  <span className="font-medium tabular-nums">
                    {formatCurrency(Math.abs(target.amount))}
                  </span>
                </span>
              ))}
            </span>
            {skipped.length > 0 && (
              <span className="block text-muted-foreground">
                Non reclassées : {skipped.join(", ")}.
              </span>
            )}
            {ambiguous && (
              <span className="block text-warning">{ambiguous}.</span>
            )}
          </span>
        ),
      });
      if (!ok) return;

      const result = await createRevenueReclassification(societyId);
      if (!result.success || !result.data) {
        toast.error(result.error ?? "Erreur lors du reclassement");
        return;
      }
      if (result.data.created) {
        toast.success(
          `Écriture de reclassement créée en brouillon (${formatCurrency(result.data.totalAmount)}, ${result.data.invoiceCount} facture(s)).`
        );
        router.refresh();
      } else {
        toast.info("Rien n'a été créé : le reclassement est déjà passé ou n'a plus d'objet.");
      }
    });
  }

  return (
    <Button variant="outline" size="sm" onClick={run} disabled={isPending}>
      {isPending ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <ArrowRightLeft className="h-3 w-3" />
      )}
      Reclasser les produits par nature
    </Button>
  );
}
