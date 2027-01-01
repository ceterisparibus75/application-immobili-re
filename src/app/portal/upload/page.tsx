import { getPortalTenant } from "@/lib/portal-tenant";
import { redirect } from "next/navigation";
import { DocumentUpload } from "@/components/portal/document-upload";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Shield, FileText } from "lucide-react";
import { InsuranceUploadForm } from "../assurance/insurance-upload-form";

export default async function PortalUploadPage() {
  // Session valide ET accès portail actif (sinon déconnexion).
  const portal = await getPortalTenant();
  if (!portal) redirect("/api/portal/logout");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[var(--color-brand-deep)]">
          Envoyer un document
        </h1>
        <p className="text-muted-foreground text-sm mt-1">
          Déposez vos documents pour les transmettre à votre gestionnaire
        </p>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        {/* Assurance */}
        <Card className="shadow-brand">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Shield className="h-4 w-4 text-highlight" />
              Attestation d&apos;assurance
            </CardTitle>
            <CardDescription>
              Déposez votre attestation d&apos;assurance habitation en cours de validité
            </CardDescription>
          </CardHeader>
          <CardContent>
            {/* Date d'échéance obligatoire (A168) : même formulaire que la page Assurance. */}
            <InsuranceUploadForm key={JSON.stringify([portal.societyId,portal.tenantId])}/>
          </CardContent>
        </Card>

        {/* Document général */}
        <Card className="shadow-brand">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText className="h-4 w-4 text-info" />
              Document général
            </CardTitle>
            <CardDescription>
              Envoyez tout autre document à votre gestionnaire (justificatif, courrier, etc.)
            </CardDescription>
          </CardHeader>
          <CardContent>
            <DocumentUpload
              endpoint="/api/portal/upload-document"
              accept=".pdf,.jpg,.jpeg,.png"
              maxSizeMB={10}
              label="Déposer un document"
              description="PDF, JPG ou PNG — max 10 Mo — transmis à votre gestionnaire, qui le retrouve dans votre dossier"
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
