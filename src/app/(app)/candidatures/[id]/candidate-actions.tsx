"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ArrowRight, Loader2, UserPlus } from "lucide-react";
import { convertCandidateToTenant } from "@/actions/candidate";
import { Button } from "@/components/ui/button";
import { CandidateContactDialog, type CandidateContact } from "./candidate-contact-dialog";
import { RestoreTenantButton } from "@/components/tenants/restore-tenant-button";

type CandidateActionsProps = {
  societyId: string;
  candidateId: string;
  contact: CandidateContact;
  /** Locataire créé depuis cette candidature, s'il est toujours accessible. */
  convertedTenantId: string | null;
  /** Locataire créé puis archivé (A369) : fiche inaccessible, aucune recréation. */
  convertedTenantArchived?: boolean;
  /** Locataire créé introuvable (fiche supprimée) : libellé distinct de l'archivage. */
  convertedTenantMissing?: boolean;
  /** Date d'archivage déjà formatée, si connue. */
  convertedTenantArchivedAt?: string | null;
  /** Locataire archivé restaurable (présent, non anonymisé). */
  restorableTenantId?: string | null;
  /** GESTIONNAIRE minimum (rôle lu par la page) : bouton « Restaurer le locataire ». */
  canEdit?: boolean;
};

export function CandidateActions({
  societyId,
  candidateId,
  contact,
  convertedTenantId,
  convertedTenantArchived = false,
  convertedTenantMissing = false,
  convertedTenantArchivedAt = null,
  restorableTenantId = null,
  canEdit = false,
}: CandidateActionsProps) {
  const canRestore = Boolean(restorableTenantId) && canEdit;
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
      {convertedTenantMissing ? (
        <p role="status" className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning">
          Le locataire créé depuis cette candidature n&apos;est plus accessible.
          Aucun nouveau locataire ne sera créé depuis cette candidature.
        </p>
      ) : convertedTenantArchived ? (
        <div className="space-y-2">
          <p role="status" className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning">
            Le locataire créé depuis cette candidature a été archivé
            {convertedTenantArchivedAt ? ` le ${convertedTenantArchivedAt}` : ""} : sa fiche n&apos;est plus accessible.
            Aucun nouveau locataire ne sera créé depuis cette candidature.
            {canRestore ? " Vous pouvez le restaurer." : ""}
          </p>
          {canRestore && restorableTenantId && (
            <RestoreTenantButton societyId={societyId} tenantId={restorableTenantId} className="w-full gap-2" />
          )}
        </div>
      ) : convertedTenantId ? (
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
      {!convertedTenantId && !convertedTenantArchived && !convertedTenantMissing && missingEmail && (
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
