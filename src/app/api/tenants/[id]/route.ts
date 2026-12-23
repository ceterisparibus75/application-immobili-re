import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";

/**
 * Fiche d'un locataire pour le formulaire « Modifier le locataire »
 * (`/locataires/[id]/modifier`), seul appelant.
 *
 * Revue de sécurité du 20/12/2026 : réservée au rôle GESTIONNAIRE (celui qu'exige
 * `updateTenant`), champs en liste blanche (ceux du formulaire) — ni pièce
 * d'identité, ni Kbis, ni chemins de stockage, ni traces d'archivage —, locataires
 * archivés exclus.
 */
const TENANT_EDIT_SELECT = {
  id: true,
  entityType: true,
  email: true,
  billingEmail: true,
  phone: true,
  mobile: true,
  riskIndicator: true,
  notes: true,
  defaultInvoiceNote: true,
  displayName: true,
  companyName: true,
  companyLegalForm: true,
  siret: true,
  codeAPE: true,
  vatNumber: true,
  companyAddress: true,
  shareCapital: true,
  legalRepName: true,
  legalRepTitle: true,
  legalRepEmail: true,
  legalRepPhone: true,
  lastName: true,
  firstName: true,
  birthDate: true,
  birthPlace: true,
  personalAddress: true,
  autoEntrepreneurSiret: true,
} as const;

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const context = await requireActiveSocietyRouteContext({ access: { module: "locataires", permission: "read" }, minRole: "GESTIONNAIRE" });
    if (context instanceof NextResponse) return context;

    const tenant = await prisma.tenant.findFirst({
      where: { id, societyId: context.societyId, deletedAt: null },
      select: TENANT_EDIT_SELECT,
    });

    if (!tenant) {
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Locataire introuvable" } }, { status: 404 });
    }

    return NextResponse.json({ data: tenant });
  } catch {
    return NextResponse.json({ error: { code: "INTERNAL_ERROR", message: "Erreur serveur" } }, { status: 500 });
  }
}
