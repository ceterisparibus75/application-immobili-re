"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Bot, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { rerunAllValuations } from "@/actions/valuation";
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

export function RerunValuationsButton() {
  const [loading, setLoading] = useState(false);

  async function handleRerun() {
    setLoading(true);
    try {
      const result = await rerunAllValuations();
      const data = result.data;
      if (result.success && data) {
        if (data.failed > 0) {
          toast.warning(`Réévaluation terminée : ${data.message}`);
        } else {
          toast.success(`Réévaluation terminée : ${data.message}`);
        }
      } else {
        toast.error(result.error ?? "Erreur lors de la réévaluation");
      }
    } catch {
      toast.error("Erreur lors de la réévaluation");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          disabled={loading}
          className="gap-1.5"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Bot className="h-4 w-4" />
          )}
          {loading ? "Réévaluation en cours..." : "Réévaluer tous les biens (IA)"}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Réévaluer tous les biens ?</AlertDialogTitle>
          <AlertDialogDescription>
            Une nouvelle évaluation IA est lancée pour chaque immeuble. Rien
            n&apos;est supprimé : les évaluations précédentes, leurs analyses,
            les rapports d&apos;experts et les comparables restent consultables
            dans l&apos;historique. La valeur de marché d&apos;un immeuble
            n&apos;est remplacée que si sa nouvelle évaluation aboutit ; en cas
            d&apos;échec, l&apos;ancienne valeur est conservée et l&apos;échec est
            signalé dans le bilan. Cela peut prendre plusieurs minutes et
            consommer des crédits API.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Annuler</AlertDialogCancel>
          <AlertDialogAction onClick={handleRerun}>
            Confirmer la réévaluation
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
