import { NextRequest, NextResponse } from "next/server";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant, type PortalTenantContext } from "@/lib/portal-tenant";
import { resolvePortalLeaseFile, servePortalFile } from "@/lib/portal-files";

/**
 * Consultation du contrat de bail par le locataire (A221, 17/12/2026).
 * Session du portail vérifiée, bail du locataire (société, non supprimé), contrat
 * relu dans le stockage à chaque consultation (`leaseFileStoragePath`, à défaut le
 * chemin retrouvé dans l'ancienne URL) — jamais l'URL signée de 24 h enregistrée au
 * dépôt. `?dl=1` force le téléchargement.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let portal: PortalTenantContext | null;
  try {
    portal = await resolvePortalTenant(await requirePortalAuth());
  } catch {
    portal = null;
  }
  if (!portal) return NextResponse.json({ error: "Accès non autorisé" }, { status: 401 });

  const { id } = await params;
  const file = await resolvePortalLeaseFile(portal, id);
  if (!file) return NextResponse.json({ error: "Contrat de bail introuvable" }, { status: 404 });

  const download = new URL(req.url).searchParams.get("dl") === "1";
  return servePortalFile(file, portal.societyId, { download });
}
