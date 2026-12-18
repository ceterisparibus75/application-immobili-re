"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2 } from "lucide-react";
import { markAssemblyHeld } from "@/actions/copropriete";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSociety } from "@/providers/society-provider";

/**
 * « Marquer comme tenue » : réservé à l'administrateur (vérifié par l'action
 * serveur). Les décisions de cette assemblée peuvent ensuite être enregistrées
 * sans attendre le lendemain ; ses votes ne peuvent plus être modifiés.
 */
export function MarkAssemblyHeldButton({ assemblyId, title, status }: { assemblyId: string; title: string; status: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const { activeSociety } = useSociety();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState("");

  const isAdmin = activeSociety?.role === "ADMIN_SOCIETE" || activeSociety?.role === "SUPER_ADMIN";
  if (!activeSociety || !isAdmin || status === "COMPLETED" || status === "CANCELLED") return null;

  async function handleClick() {
    if (!activeSociety) return;
    setError("");
    const ok = await confirm({
      title: `Marquer « ${title} » comme tenue ?`,
      description: "L'assemblée passera au statut Terminée : ses décisions sur les budgets pourront être enregistrées aussitôt, et les votes de ses résolutions ne pourront plus être modifiés. Toutes ses résolutions doivent être clôturées.",
      confirmLabel: "Marquer comme tenue",
    });
    if (!ok) return;
    startTransition(async () => {
      const result = await markAssemblyHeld(activeSociety.id, assemblyId);
      if (result.success) router.refresh();
      else setError(result.error ?? "L'assemblée n'a pas pu être marquée comme tenue.");
    });
  }

  return (
    <div className="mt-2">
      <Button size="sm" variant="outline" onClick={handleClick} disabled={isPending}>
        {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
        Marquer comme tenue
      </Button>
      {error && (
        <p role="alert" className="text-xs text-destructive mt-1">
          {error}
        </p>
      )}
    </div>
  );
}
