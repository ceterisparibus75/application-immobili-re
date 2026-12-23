"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ArrowRight, Loader2, RotateCcw, UserPlus } from "lucide-react";
import { convertCandidateToTenant, reopenCandidate } from "@/actions/candidate";
import { CANDIDATE_STATUS_LABELS } from "@/lib/labels/candidate-status";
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
  /** GESTIONNAIRE minimum (rôle lu par la page) : boutons « Restaurer le locataire » et « Rouvrir le dossier ». */
  canEdit?: boolean;
  /** A566 : dossier clos (refusé ou désisté) — pas de conversion sans réouverture. */
  closedStatus?: "REJECTED" | "WITHDRAWN" | null;
};

const CLOSED_EXPLANATION: Record<"REJECTED" | "WITHDRAWN", string> = {
  REJECTED: "Cette candidature a été refusée",
  WITHDRAWN: "Le candidat s'est désisté",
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
  closedStatus = null,
}: CandidateActionsProps) {
  const canRestore = Boolean(restorableTenantId) && canEdit;
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [contactOpen, setContactOpen] = useState(false);
  const missingEmail = !contact.email;

  function handleReopen() {
    startTransition(async () => {
      const result = await reopenCandidate(societyId, candidateId);
      if (!result.success || !result.data) {
        toast.error(result.error ?? "Réouverture impossible");
        return;
      }
      toast.success(`Dossier rouvert à l'étape « ${CANDIDATE_STATUS_LABELS[result.data.status]} »`);
      router.refresh();
    });
  }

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
      ) : closedStatus ? (
        <div className="space-y-2">
          <p role="status" className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground">
            {CLOSED_EXPLANATION[closedStatus]} : le dossier est clos et sorti du suivi actif.
            Rouvrez le dossier avant de créer le locataire.
            {canEdit ? "" : " Seul un gestionnaire disposant du droit d’écriture dans Locataires peut le rouvrir."}
          </p>
          {canEdit && (
            <Button type="button" variant="outline" onClick={handleReopen} disabled={isPending} className="w-full gap-2">
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
              Rouvrir le dossier
            </Button>
          )}
        </div>
      ) : !canEdit ? (
        <p role="status">Dossier en lecture seule. La création exige le droit d’écriture dans Locataires.</p>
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
      {canEdit && !convertedTenantId && !convertedTenantArchived && !convertedTenantMissing && !closedStatus && missingEmail && (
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
