"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ArrowRight, Loader2, UserPlus } from "lucide-react";
import { convertCandidateToTenant } from "@/actions/candidate";
import { Button } from "@/components/ui/button";
import { CandidateContactDialog, type CandidateContact } from "./candidate-contact-dialog";

type CandidateActionsProps = {
  societyId: string;
  candidateId: string;
  contact: CandidateContact;
  /** Locataire déjà créé depuis cette candidature. */
  convertedTenantId: string | null;
};

export function CandidateActions({
  societyId,
  candidateId,
  contact,
  convertedTenantId,
}: CandidateActionsProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [contactOpen, setContactOpen] = useState(false);
  const missingEmail = !contact.email;

  function handleConvert() {
    if (missingEmail) {
      // Courriel manquant : proposer de le compléter plutôt qu'un refus sec.
      toast.info("Complétez le courriel du candidat pour créer le locataire.");
      setContactOpen(true);
      return;
    }
    startTransition(async () => {
      const result = await convertCandidateToTenant(societyId, candidateId);
      if (!result.success || !result.data) {
        toast.error(result.error ?? "Conversion impossible");
        return;
      }

      if (result.data.alreadyConverted) {
        toast.info(result.data.message ?? "Cette candidature a déjà été convertie.");
      } else {
        toast.success("Locataire créé depuis la candidature");
      }
      router.push(`/locataires/${result.data.tenantId}`);
      router.refresh();
    });
  }

  return (
    <div className="space-y-2">
      {convertedTenantId ? (
        <Button
          type="button"
          onClick={() => router.push(`/locataires/${convertedTenantId}`)}
          className="w-full gap-2"
          variant="outline"
        >
          Ouvrir le locataire créé
          <ArrowRight className="h-4 w-4" />
        </Button>
      ) : (
        <Button
          type="button"
          onClick={handleConvert}
          disabled={isPending}
          className="w-full gap-2 bg-brand-gradient-soft text-white hover:opacity-90"
        >
          {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
          Créer le locataire
          {!isPending && <ArrowRight className="h-4 w-4" />}
        </Button>
      )}
      {!convertedTenantId && missingEmail && (
        <p className="text-xs text-muted-foreground">
          Le courriel du candidat manque : complétez-le avec « Modifier les coordonnées » avant de créer le locataire.
        </p>
      )}
      <CandidateContactDialog
        societyId={societyId}
        candidateId={candidateId}
        contact={contact}
        open={contactOpen}
        onOpenChange={setContactOpen}
        focusField={missingEmail ? "email" : undefined}
      />
    </div>
  );
}
