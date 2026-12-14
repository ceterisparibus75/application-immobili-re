import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";

export async function GET() {
  try {
    const session = await requirePortalAuth();

    // Locataire de la session (tenantId du JWT) : actif, non supprimé, accès portail
    // non révoqué et email de session toujours habilité — jamais de recherche par email.
    const portal = await resolvePortalTenant(session);
    const tenant = portal ? { id: portal.tenantId, societyId: portal.societyId } : null;
    if (!tenant) {
      return NextResponse.json({ error: "Locataire introuvable" }, { status: 404 });
    }

    // Baux avec PDF
    const leases = await prisma.lease.findMany({
      where: { tenantId: tenant.id, societyId: tenant.societyId, deletedAt: null },
      select: {
        id: true,
        leaseType: true,
        status: true,
        startDate: true,
        endDate: true,
        currentRentHT: true,
        leaseFileUrl: true,
        lot: {
          select: {
            number: true,
            building: { select: { name: true, addressLine1: true, city: true } },
          },
        },
      },
      orderBy: { startDate: "desc" },
    });

    // Factures (appels de loyer + quittances)
    const invoices = await prisma.invoice.findMany({
      where: { tenantId: tenant.id, societyId: tenant.societyId },
      select: {
        id: true,
        invoiceNumber: true,
        invoiceType: true,
        status: true,
        totalHT: true,
        totalTTC: true,
        issueDate: true,
        dueDate: true,
        fileUrl: true,
      },
      orderBy: { issueDate: "desc" },
      take: 100,
    });

    return NextResponse.json({ leases, invoices });
  } catch (error) {
    console.error("[portal/documents]", error);
    return NextResponse.json({ error: "Accès non autorisé" }, { status: 401 });
  }
}
