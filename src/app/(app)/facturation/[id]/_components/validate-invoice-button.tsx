"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { validateInvoice } from "@/actions/invoice";
import { useConfirm } from "@/components/ui/confirm-dialog";

interface Props {
  invoiceId: string;
  societyId: string;
}

export function ValidateInvoiceButton({ invoiceId, societyId }: Props) {
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const confirm = useConfirm();

  async function handleValidate() {
    setLoading(true);
    try {
      let result = await validateInvoice(societyId, invoiceId);
      // Avoir supérieur au reste dû de sa facture d'origine : confirmation explicite,
      // le surplus reste un crédit du locataire (garde-fou du 15/12/2026).
      if (!result.success && result.surplusAvoir) {
        const ok = await confirm({
          title: "L'avoir dépasse le reste dû de la facture",
          description: result.surplusAvoir.message,
          confirmLabel: "Valider quand même",
        });
        if (!ok) return;
        result = await validateInvoice(societyId, invoiceId, { confirmerSurplusAvoir: true });
      }
      if (result.success) {
        toast.success("Facture validée — un numéro lui a été attribué");
        router.refresh();
      } else {
        toast.error(result.error ?? "Erreur lors de la validation");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <Button onClick={handleValidate} disabled={loading} size="sm">
      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <CheckCircle2 className="h-4 w-4" />
      )}
      {loading ? "Validation…" : "Valider"}
    </Button>
  );
}