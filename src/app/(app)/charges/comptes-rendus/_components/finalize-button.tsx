"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { finalizeChargeReport } from "@/actions/charge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { formatCurrency } from "@/lib/utils";

export function FinalizeButton({ societyId, id, label, reviewed }: {
  societyId: string; id: string; label: string;
  reviewed: NonNullable<Parameters<typeof finalizeChargeReport>[2]>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      const result = await finalizeChargeReport(societyId, id, reviewed);
      if (!result.success) return setError(result.error ?? "Finalisation impossible.");
      setOpen(false);
      router.refresh();
    } catch {
      setError("Connexion interrompue. Actualisez la page pour vérifier le statut.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm">Finaliser</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Finaliser ce décompte ?</DialogTitle></DialogHeader>
        <p className="font-medium">{label}</p>
        <p>Avant TVA éventuelle · {formatCurrency(reviewed.totalCharges)} de charges − {formatCurrency(reviewed.totalProvisions)} de provisions appelées = {formatCurrency(reviewed.balance)}</p>
        <p className="text-sm">Le décompte sera figé. Il sera visible sur le portail uniquement si le titulaire actuel est le seul concerné. La création du document de facturation et l’envoi par courriel restent des actions séparées.</p>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Annuler</Button>
          <Button disabled={busy} onClick={confirm}>{busy ? "Finalisation…" : "Confirmer la finalisation"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
