"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { RefreshCw, Loader2, Check } from "lucide-react";
import { syncTenantsToContacts, type PendingContactOverwrite } from "@/actions/tenant-mutations";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

/** Nombre de fiches détaillées dans la confirmation (les suivantes sont comptées). */
const MAX_LISTED = 8;

function display(value: string | null): string {
  return value === null ? "(vide)" : `« ${value} »`;
}

function SyncSummary({ items, deactivations }: { items: PendingContactOverwrite[]; deactivations: number }) {
  const listed = items.slice(0, MAX_LISTED);
  const rest = items.length - listed.length;
  return (
    <span className="block space-y-2 text-sm">
      {deactivations > 0 && (
        <span className="block">
          {deactivations > 1
            ? `${deactivations} fiches de locataires archivés ou fusionnés seront retirées de l'annuaire`
            : "Une fiche de locataire archivé ou fusionné sera retirée de l'annuaire"}{" "}
          (conservée{deactivations > 1 ? "s" : ""}, avec leurs notes, mais plus affichée{deactivations > 1 ? "s" : ""} dans la liste des contacts).
        </span>
      )}
      {items.length > 0 && (
        <span className="block">
          Ces fiches d&apos;annuaire ont des valeurs différentes de celles du locataire. La synchronisation
          les remplacera par celles de la fiche du locataire ; pour garder une valeur, annulez et
          modifiez la fiche du locataire.
        </span>
      )}
      <span className="block space-y-1">
        {listed.map((item) => (
          <span key={item.contactId} className="block">
            <span className="font-medium">{item.name}</span> :{" "}
            {item.fields.map((f) => `${f.label} ${display(f.current)} → ${display(f.next)}`).join(" ; ")}
          </span>
        ))}
      </span>
      {rest > 0 && (
        <span className="block">… et {rest} autre{rest > 1 ? "s" : ""} fiche{rest > 1 ? "s" : ""}.</span>
      )}
    </span>
  );
}

export function SyncTenantsButton({ societyId }: { societyId: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  async function handleSync() {
    setLoading(true);
    let result = await syncTenantsToContacts(societyId);

    // Valeurs de fiches liées qui seraient remplacées (A590) et fiches qui
    // seraient retirées de l'annuaire (revue R17, M6) : rien n'a été écrit, la
    // synchronisation attend une confirmation explicite.
    const pending = result.success ? (result.data?.pendingOverwrites ?? []) : [];
    const deactivations = result.success ? (result.data?.pendingDeactivations ?? 0) : 0;
    if (pending.length > 0 || deactivations > 0) {
      setLoading(false);
      const ok = await confirm({
        title: pending.length === 0
          ? "Retirer de l'annuaire les fiches de locataires archivés ?"
          : pending.length > 1
            ? `Remplacer les valeurs de ${pending.length} fiches d'annuaire ?`
            : "Remplacer les valeurs d'une fiche d'annuaire ?",
        description: <SyncSummary items={pending} deactivations={deactivations} />,
        confirmLabel: pending.length > 0 ? "Remplacer et synchroniser" : "Synchroniser",
        destructive: true,
      });
      if (!ok) {
        toast.info("Synchronisation annulée : aucune fiche n'a été modifiée");
        return;
      }
      setLoading(true);
      result = await syncTenantsToContacts(societyId, { confirmOverwrites: true });
    }
    setLoading(false);

    if (result.success && result.data) {
      setDone(true);
      const { created, updated, deactivated } = result.data;
      if (created === 0 && updated === 0 && deactivated === 0) {
        toast.info("Tous les locataires sont déjà synchronisés");
      } else {
        const parts = [
          `${created} contact${created !== 1 ? "s" : ""} créé${created !== 1 ? "s" : ""}`,
          ...(updated > 0 ? [`${updated} mis à jour`] : []),
          ...(deactivated > 0
            ? [`${deactivated} retiré${deactivated !== 1 ? "s" : ""} de l'annuaire (locataire${deactivated !== 1 ? "s" : ""} archivé${deactivated !== 1 ? "s" : ""})`]
            : []),
        ];
        toast.success(parts.join(", "));
      }
      router.refresh();
    } else {
      toast.error(result.error ?? "Erreur lors de la synchronisation");
    }
  }

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void handleSync()}
      disabled={loading || done}
      className="rounded-lg border-border/60 gap-1.5"
    >
      {loading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : done ? (
        <Check className="h-3.5 w-3.5 text-success" />
      ) : (
        <RefreshCw className="h-3.5 w-3.5" />
      )}
      {done ? "Synchronisé" : "Synchroniser les locataires"}
    </Button>
  );
}
