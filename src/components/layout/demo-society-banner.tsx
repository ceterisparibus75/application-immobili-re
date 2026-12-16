"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FlaskConical, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSociety } from "@/providers/society-provider";

/**
 * Bandeau de la société de démonstration (audit A264) : visible sur toutes les
 * pages tant que la société active est la démo, avec « Supprimer la démo »
 * (confirmation, suppression de la société et de toutes ses données, retour
 * sur la société réelle).
 */
export function DemoSocietyBanner() {
  const { activeSociety } = useSociety();
  const router = useRouter();
  const confirm = useConfirm();
  const [deleting, setDeleting] = useState(false);

  if (!activeSociety?.isDemo) return null;
  const demoId = activeSociety.id;

  async function handleDelete() {
    const ok = await confirm({
      title: "Supprimer la société de démonstration ?",
      description:
        "La société de démonstration et toutes ses données (immeuble, lots, locataire, bail, factures, banque et tout ce que vous y avez ajouté) seront supprimées. Vos sociétés réelles ne sont pas touchées.",
      confirmLabel: "Supprimer la démo",
      destructive: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/onboarding/demo?societyId=${encodeURIComponent(demoId)}`, { method: "DELETE" });
      const body = (await res.json().catch(() => null)) as
        | { error?: string; data?: { message?: string; nextSocietyId?: string | null } }
        | null;
      if (!res.ok) {
        toast.error(body?.error ?? "La société de démonstration n'a pas pu être supprimée. Réessayez.");
        return;
      }
      toast.success(body?.data?.message ?? "La société de démonstration a été supprimée.");
      router.push(body?.data?.nextSocietyId ? "/dashboard" : "/proprietaire/setup");
      router.refresh();
    } catch {
      toast.error("La société de démonstration n'a pas pu être supprimée. Vérifiez votre connexion.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div
      role="status"
      className="flex flex-col gap-2 border-b border-warning-border bg-warning-soft px-6 py-2 text-sm text-warning sm:flex-row sm:items-center sm:justify-between lg:px-8"
    >
      <p className="flex items-center gap-2">
        <FlaskConical className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          <strong className="font-semibold">Société de démonstration</strong> — données fictives : aucun courriel
          n&apos;est envoyé et aucune tâche automatique ne s&apos;exécute.
        </span>
      </p>
      <Button variant="outline" size="sm" onClick={handleDelete} disabled={deleting} className="gap-1.5 self-start sm:self-auto">
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        {deleting ? "Suppression…" : "Supprimer la démo"}
      </Button>
    </div>
  );
}
