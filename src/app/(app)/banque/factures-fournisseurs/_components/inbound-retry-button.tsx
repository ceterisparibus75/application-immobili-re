"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { retrySupplierInboundAttachment } from "@/actions/supplier-inbound";

/** Reprise manuelle d'une pièce jointe reçue par courriel et restée en erreur (A225). */
export function InboundRetryButton({ societyId, attachmentId }: { societyId: string; attachmentId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 gap-1.5 text-xs"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await retrySupplierInboundAttachment(societyId, attachmentId);
          if (result.success) {
            toast.success("Pièce importée : la facture est en attente de validation.");
          } else {
            toast.error(result.error ?? "L'import a de nouveau échoué.");
          }
          router.refresh();
        })
      }
    >
      <RotateCw className={`h-3.5 w-3.5${pending ? " animate-spin" : ""}`} />
      {pending ? "Import…" : "Réessayer"}
    </Button>
  );
}
