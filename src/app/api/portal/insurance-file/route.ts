import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { serveTenantInsuranceFile } from "@/lib/tenant-insurance-file";

/**
 * Consultation de son attestation d'assurance par le locataire (A170, 17/12/2026).
 * Route authentifiée (session du portail, accès actif) : le fichier est lu côté
 * serveur à chaque consultation. Remplace le lien signé de 24 heures enregistré au
 * dépôt, qui cessait de fonctionner le lendemain. Seul un chemin
 * `insurance/<tenantId>/…` du locataire connecté est servi.
 */
export async function GET() {
  let tenantId: string;
  let societyId: string;
  try {
    const session = await requirePortalAuth();
    const portal = await resolvePortalTenant(session);
    if (!portal) return NextResponse.json({ error: "Accès non autorisé" }, { status: 401 });
    tenantId = portal.tenantId;
    societyId = portal.societyId;
  } catch {
    return NextResponse.json({ error: "Accès non autorisé" }, { status: 401 });
  }

  const tenant = await prisma.tenant.findFirst({
    where: { id: tenantId, societyId },
    select: { insuranceStoragePath: true },
  });
  return serveTenantInsuranceFile(tenantId, tenant?.insuranceStoragePath, "portal/insurance-file");
}
