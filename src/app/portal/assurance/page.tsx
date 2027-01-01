import {expiryLabel} from "./receipt";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Shield, FileText, ExternalLink } from "lucide-react";
import { redirect } from "next/navigation";
import { formatDate } from "@/lib/utils";
import { InsuranceUploadForm } from "./insurance-upload-form";
import { INSURANCE_EXPIRY_MISSING_MESSAGE } from "@/lib/tenant-insurance";

export default async function PortalAssurancePage() {
  let session;
  try {
    session = await requirePortalAuth();
  } catch {
    redirect("/portal/login");
  }

  // Locataire de la session (tenantId du JWT) : actif, accès portail non révoqué —
  // jamais de recherche par email, qui traverserait les sociétés.
  const portal = await resolvePortalTenant(session);
  if (!portal) redirect("/api/portal/logout");

  const tenants = await prisma.tenant.findMany({
    where: { id: portal.tenantId, societyId: portal.societyId },
    select: {
      id: true,
      insuranceStoragePath: true,
      insuranceUploadedAt: true,
      insuranceExpiresAt: true,
      society: { select: { name: true } },
    },
  });

  if (tenants.length === 0) redirect("/portal/login");

  // Vérifier si au moins un locataire a une assurance
  const hasInsurance = tenants.some((t) => !!t.insuranceUploadedAt);
  // Prendre le premier qui a une assurance pour afficher les infos
  const tenantWithInsurance = tenants.find((t) => !!t.insuranceUploadedAt);

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Attestation d&apos;assurance</h1>
        <p className="text-muted-foreground">
          Déposez votre attestation d&apos;assurance en cours de validité
        </p>
      </div>

      {!hasInsurance && <p className="text-sm">Aucun dépôt daté dans ce dossier.</p>}
      {hasInsurance && tenantWithInsurance && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Shield className="h-4 w-4" />
              Attestation actuelle
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center gap-3">
              <Badge variant="success">Déposée</Badge>
              <span className="text-sm text-muted-foreground">
                le {formatDate(tenantWithInsurance.insuranceUploadedAt!)}
              </span>
            </div>
            {tenantWithInsurance.insuranceExpiresAt ? (
              <p className="text-sm text-muted-foreground">
                {expiryLabel(tenantWithInsurance.insuranceExpiresAt)}
              </p>
            ) : (
              <p className="text-sm text-warning">{INSURANCE_EXPIRY_MISSING_MESSAGE}</p>
            )}
            {tenantWithInsurance.insuranceStoragePath ? (
              <a
                href="/api/portal/insurance-file"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Voir le document (nouvel onglet)
              </a>
            ) : <p>Le dépôt est daté mais la pièce n’est pas disponible ici. Vérifiez avec votre gestionnaire avant de la remplacer.</p>}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4" />
            {hasInsurance ? "Mettre à jour l\u2019attestation" : "Déposer une attestation"}
          </CardTitle>
          <CardDescription>
            Fichier PDF uniquement, 10 Mo maximum
          </CardDescription>
        </CardHeader>
        <CardContent>
          <InsuranceUploadForm key={JSON.stringify([portal.societyId,portal.tenantId])}
            previous={tenantWithInsurance?.insuranceExpiresAt?.toISOString().slice(0,10)}/>
        </CardContent>
      </Card>
    </div>
  );
}
