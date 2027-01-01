"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { FileCheck2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { generateMissingQuittances } from "@/actions/invoice";

export function MissingQuittancesButton({ societyId }: { societyId: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function handleGenerate(): Promise<void> {
    setLoading(true);
    try {
      const result = await generateMissingQuittances(societyId);
      if (!result.success || !result.data) {
        toast.error(result.error ?? "Erreur lors du rattrapage des quittances");
        return;
      }
      const { generated, failed, remaining, duplicates, repaired, deferred } = result.data;
      if (duplicates) toast.warning(`${duplicates} groupe(s) de quittances à vérifier pour la même période. Aucun reçu supprimé.`);
      if (deferred) toast.warning(`${deferred} reprise(s) à vérifier dans les quittances et les preuves d’envoi.`);
      if (repaired) toast.success(`${repaired} PDF rétabli(s) sans renvoi.`);
      if (failed) toast.error(`${failed} échec(s) de traitement`);
      if (generated) toast.success(`${generated} demande(s) traitée(s). Consultez les preuves pour confirmer les envois.`);
      if (remaining) toast.info(`${remaining} opération(s) restante(s), relancez le rattrapage.`);
      if (!generated && !failed && !remaining && !duplicates && !deferred && !repaired) {
        toast.success("Aucune quittance manquante");
      }
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileCheck2 className="h-4 w-4" />}
          Générer les quittances manquantes
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Générer les quittances manquantes ?</AlertDialogTitle>
          <AlertDialogDescription>
            Une quittance sera créée pour chaque appel de loyer payé qui n&apos;en a pas encore, puis
            envoyée par email au locataire et déposée dans son espace. Traitement par lots de 15.
            Jusqu’à trois PDF interrompus depuis plus de 15 minutes pourront être rétablis sans renvoi.
            Les doublons possibles seront signalés sans suppression.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={loading}>Annuler</AlertDialogCancel>
          <AlertDialogAction onClick={handleGenerate} disabled={loading}>
            {loading ? "Génération…" : "Générer et envoyer"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
