"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, RotateCcw } from "lucide-react";
import { restoreTenant } from "@/actions/tenant-restore";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";

/**
 * Bouton « Restaurer le locataire » (fiche du locataire archivé, fiche de la
 * candidature). Confirmation à l'écran ; l'accès au portail n'est pas rouvert.
 */
export function RestoreTenantButton({
  societyId,
  tenantId,
  className,
}: {
  societyId: string;
  tenantId: string;
  className?: string;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState("");

  async function handleRestore() {
    const accepted = await confirm({
      title: "Restaurer ce locataire ?",
      description:
        "Il réapparaîtra dans les listes et pourra de nouveau recevoir un bail et des factures. Son accès au portail reste fermé : invitez-le de nouveau depuis sa fiche si besoin.",
      confirmLabel: "Restaurer",
    });
    if (!accepted) return;

    setError("");
    startTransition(async () => {
      const result = await restoreTenant(societyId, tenantId);
      if (!result.success) {
        setError(result.error ?? "Restauration impossible");
        return;
      }
      toast.success("Locataire restauré");
      // Non bloquant : un autre locataire actif a le même courriel.
      if (result.data?.warning) toast.warning(result.data.warning);
      router.push(`/locataires/${tenantId}`);
      router.refresh();
    });
  }

  return (
    <div className="space-y-1">
      <Button type="button" variant="outline" onClick={handleRestore} disabled={isPending} className={className}>
        {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
        Restaurer le locataire
      </Button>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
