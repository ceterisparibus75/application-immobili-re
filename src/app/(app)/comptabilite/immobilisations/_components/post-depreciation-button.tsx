"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { postFixedAssetDepreciation } from "@/actions/fixed-asset";
import {
  SERVICE_START_BEFORE_ACQUISITION_PLAN_MESSAGE,
  SERVICE_START_BEFORE_ACQUISITION_PLAN_SHORT_MESSAGE,
} from "@/lib/fixed-assets";
import { Calculator, Loader2 } from "lucide-react";

type PostDepreciationButtonProps = {
  societyId: string;
  fixedAssetId: string;
  fiscalYear: number;
};

export function PostDepreciationButton({
  societyId,
  fixedAssetId,
  fiscalYear,
}: PostDepreciationButtonProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function handleClick() {
    startTransition(async () => {
      const result = await postFixedAssetDepreciation(societyId, { fixedAssetId, fiscalYear });
      if (result.success) {
        toast.success(`Dotation ${fiscalYear} générée en brouillon`);
        router.refresh();
      } else if (result.error === SERVICE_START_BEFORE_ACQUISITION_PLAN_MESSAGE) {
        // Relecture R14 : le message complet (définition et marche à suivre)
        // est trop long pour un toast ; il figure sur la fiche.
        toast.error(SERVICE_START_BEFORE_ACQUISITION_PLAN_SHORT_MESSAGE, {
          action: {
            label: "Ouvrir la fiche",
            onClick: () => router.push(`/comptabilite/immobilisations/${fixedAssetId}`),
          },
        });
      } else {
        toast.error(result.error ?? "Erreur lors de la génération");
      }
    });
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={handleClick} disabled={isPending}>
      {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Calculator className="h-4 w-4" />}
      Générer
    </Button>
  );
}
