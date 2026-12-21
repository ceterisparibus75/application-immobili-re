"use client";

import { AllocationSheet } from "./allocation-sheet";
import { formatCurrency } from "@/lib/utils";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { generateJournalEntry, unreconcile } from "@/actions/bank-reconciliation";

/**
 * Actions d'un rapprochement effectué : générer l'écriture de banque (BQUE)
 * et annuler le rapprochement (avec confirmation). Bouton désactivé pendant
 * l'envoi, toast de succès ou d'erreur, erreur serveur affichée sous les boutons.
 */
export function ReconciledItemActions({
  societyId,
  reconciliationId,
  transactionId,
  hasJournalEntry,
  residual = 0,
}: {
  societyId: string;
  reconciliationId: string;
  transactionId: string;
  hasJournalEntry: boolean;
  residual?: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  const [action, setAction] = useState<"generate" | "unreconcile" | null>(null);
  const [error, setError] = useState<string | null>(null);

  function handleGenerate() {
    setError(null);
    setAction("generate");
    startTransition(async () => {
      const result = await generateJournalEntry(societyId, transactionId);
      if (result.success) {
        toast.success("Écriture de banque générée");
        router.refresh();
      } else {
        const message = result.error ?? "Erreur lors de la génération de l'écriture";
        setError(message);
        toast.error(message);
      }
    });
  }

  async function handleUnreconcile() {
    const ok = await confirm({
      title: "Annuler ce rapprochement ?",
      description:
        "L'opération bancaire redevient « à rapprocher ». Un paiement créé par ce rapprochement est retiré et l'écriture de banque non validée est supprimée.",
      confirmLabel: "Annuler le rapprochement",
      destructive: true,
    });
    if (!ok) return;
    setError(null);
    setAction("unreconcile");
    startTransition(async () => {
      const result = await unreconcile(societyId, reconciliationId);
      if (result.success) {
        toast.success("Rapprochement annulé");
        router.refresh();
      } else {
        const message = result.error ?? "Erreur lors de l'annulation";
        setError(message);
        toast.error(message);
      }
    });
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center gap-2">
        {residual > 0 && <>
          <Button type="button" size="sm" onClick={() => setOpen(true)} disabled={pending}>
            Affecter le reliquat · {formatCurrency(residual)}
          </Button>
          {open && <AllocationSheet societyId={societyId} transactionId={transactionId} onClose={() => setOpen(false)} />}
        </>}
        {!hasJournalEntry && (
          <Button type="button" variant="outline" size="sm" className="h-9" onClick={handleGenerate} disabled={pending}>
            {pending && action === "generate" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Générer l&apos;écriture de banque
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-9 text-muted-foreground hover:text-destructive"
          onClick={() => void handleUnreconcile()}
          disabled={pending}
        >
          {pending && action === "unreconcile" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Annuler le rapprochement
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
