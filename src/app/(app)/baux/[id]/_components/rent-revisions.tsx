"use client";

import type { SocietyRevisionItem } from "@/actions/rent-revision-list";
import { RevisionCard } from "@/components/revisions/revision-card";

/**
 * Historique des révisions du bail (tous statuts) : motif et auteur des
 * rejets / renonciations, notification, courrier et impact facturation.
 */
export function RentRevisions({
  revisions,
  societyId,
  canEdit,
}: {
  revisions: SocietyRevisionItem[];
  societyId: string;
  /** Droit de modification de l'utilisateur (GESTIONNAIRE et plus). */
  canEdit: boolean;
}) {
  if (revisions.length === 0) {
    return <p className="text-sm text-muted-foreground">Aucune révision enregistrée</p>;
  }

  return (
    <div className="divide-y">
      {revisions.map((rev) => (
        <RevisionCard key={rev.id} revision={rev} societyId={societyId} canEdit={canEdit} />
      ))}
    </div>
  );
}
