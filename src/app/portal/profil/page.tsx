import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { ProfileContactForm } from "./_form";

export const metadata = { title: "Mon profil" };

export default async function PortalProfilePage() {
  let session;
  try {
    session = await requirePortalAuth();
  } catch {
    redirect("/portal/login");
  }

  // Locataire de la session (tenantId du JWT), accès portail non révoqué.
  const portal = await resolvePortalTenant(session);
  if (!portal) redirect("/api/portal/logout");

  const tenant = await prisma.tenant.findFirst({
    where: { id: portal.tenantId, societyId: portal.societyId },
    select: { phone: true, mobile: true, personalAddress: true, companyAddress: true, entityType: true },
  });

  if (!tenant) redirect("/portal/login");

  const address =
    tenant.entityType === "PERSONNE_MORALE"
      ? (tenant.companyAddress ?? "")
      : (tenant.personalAddress ?? "");

  return (
    <div className="max-w-lg space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Mon profil</h1>
        <p className="text-muted-foreground">Mettez à jour vos coordonnées de contact.</p>
      </div>
      <ProfileContactForm
        key={JSON.stringify([portal.societyId,portal.tenantId])}
        company={tenant.entityType==="PERSONNE_MORALE"}
        phone={tenant.phone ?? ""}
        mobile={tenant.mobile ?? ""}
        address={address}
      />
    </div>
  );
}
