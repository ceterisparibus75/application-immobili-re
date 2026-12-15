"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { generateInvoiceFromRegularization } from "@/actions/charge-regularization-invoice";
import { useSociety } from "@/providers/society-provider";

interface GenerateInvoiceButtonProps {
  regularizationId: string;
  /** Solde de la régularisation : négatif = trop-perçu → avoir. */
  balance: number;
}

export function GenerateInvoiceButton({ regularizationId, balance }: GenerateInvoiceButtonProps) {
  const isRefund = balance < 0;
  const [isLoading, setIsLoading] = useState(false);
  const { activeSociety } = useSociety();
  const router = useRouter();

  async function handleClick() {
    if (!activeSociety) return;
    setIsLoading(true);
    const result = await generateInvoiceFromRegularization(activeSociety.id, regularizationId);
    setIsLoading(false);
    if (result.success) {
      const isCreditNote = result.data?.invoiceType === "AVOIR";
      toast.success(isCreditNote ? "Avoir créé" : "Facture créée", {
        description: isCreditNote
          ? "Brouillon d'avoir disponible dans Facturation (trop-perçu de provisions à rembourser)"
          : "Brouillon disponible dans Facturation",
      });
      router.push(`/facturation/${result.data?.invoiceId}`);
    } else if (result.data?.alreadyExists && result.data.invoiceId) {
      // Document déjà créé (autre onglet, double clic) : on ouvre l'existant (A97).
      toast.error(result.error ?? "Le document de cette régularisation existe déjà");
      router.push(`/facturation/${result.data.invoiceId}`);
    } else {
      toast.error(result.error ?? "Erreur inconnue");
    }
  }

  return (
    <Button variant="outline" size="sm" onClick={handleClick} disabled={isLoading}>
      {isLoading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <FileText className="h-3.5 w-3.5" />
      )}
      {isRefund ? "Créer l'avoir" : "Facturer"}
    </Button>
  );
}