import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { serveTenantInsuranceFile } from "@/lib/tenant-insurance-file";

/**
 * GET /api/tenants/<id>/insurance-file — le gestionnaire ouvre l'attestation
 * d'assurance déposée par le locataire depuis la fiche (17/12/2026).
 * Société active et rôle GESTIONNAIRE au moins (`requireActiveSocietyRouteContext`),
 * locataire cherché dans CETTE société (anti-IDOR), puis seul un fichier du dossier
 * `insurance/<id du locataire>/` est servi (`serveTenantInsuranceFile`).
 * `/api/storage/view` reste limité aux préfixes société.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const context = await requireActiveSocietyRouteContext({ access: { module: "locataires", permission: "read" }, minRole: "GESTIONNAIRE" });
  if (context instanceof NextResponse) return context;

  const { id } = await params;
  const tenant = await prisma.tenant.findFirst({
    where: { id, societyId: context.societyId, deletedAt: null },
    select: { id: true, insuranceStoragePath: true },
  });
  if (!tenant) {
    return NextResponse.json({ error: "Locataire introuvable" }, { status: 404 });
  }
  return serveTenantInsuranceFile(tenant.id, tenant.insuranceStoragePath, "tenants/insurance-file");
}
