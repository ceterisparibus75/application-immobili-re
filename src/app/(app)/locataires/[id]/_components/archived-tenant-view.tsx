import Link from "next/link";
import { ArrowLeft, Archive } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RestoreTenantButton } from "@/components/tenants/restore-tenant-button";
import { ANONYMIZED_LABEL } from "@/lib/rgpd-anonymize";

export type ArchivedTenantSummary = {
  id: string;
  entityType: string;
  companyName: string | null;
  firstName: string | null;
  lastName: string | null;
  displayName: string | null;
  email: string | null;
  deletedAt: Date | null;
  archivedReason: string | null;
  anonymized: boolean;
};

function archivedName(tenant: ArchivedTenantSummary): string {
  if (tenant.anonymized) return ANONYMIZED_LABEL;
  if (tenant.entityType === "PERSONNE_MORALE" && tenant.companyName) return tenant.companyName;
  const name = `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim();
  return name || tenant.displayName || tenant.companyName || "Locataire";
}

/**
 * Fiche d'un locataire archivé : état, motif et bouton « Restaurer le locataire »
 * (GESTIONNAIRE minimum, comme l'action : `canEdit` calculé par la page).
 */
export function ArchivedTenantView({
  societyId,
  tenant,
  canEdit,
}: {
  societyId: string;
  tenant: ArchivedTenantSummary;
  canEdit: boolean;
}) {
  const archivedOn = tenant.deletedAt ? new Date(tenant.deletedAt).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" }) : null;
  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center gap-3">
        <Button aria-label="Retour aux locataires" asChild variant="ghost" size="icon">
          <Link href="/locataires">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <h1 className="text-2xl font-bold tracking-tight">{archivedName(tenant)}</h1>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Archive className="h-4 w-4" /> Locataire archivé
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p role="status">
            Ce locataire a été archivé{archivedOn ? ` le ${archivedOn}` : ""} : il n&apos;apparaît plus dans les listes et son accès au portail est fermé.
          </p>
          {tenant.archivedReason && !tenant.anonymized && (
            <p className="text-muted-foreground">Motif : {tenant.archivedReason}</p>
          )}
          {tenant.anonymized ? (
            <p className="text-muted-foreground">
              Ses données ont été anonymisées au titre du RGPD : il ne peut pas être restauré.
            </p>
          ) : canEdit ? (
            <>
              <p className="text-muted-foreground">
                La restauration le remet dans les listes. L&apos;accès au portail n&apos;est pas rouvert : invitez-le de nouveau depuis sa fiche si besoin.
              </p>
              <RestoreTenantButton societyId={societyId} tenantId={tenant.id} />
            </>
          ) : (
            <p className="text-muted-foreground">
              Seul un gestionnaire de la société peut le restaurer.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
