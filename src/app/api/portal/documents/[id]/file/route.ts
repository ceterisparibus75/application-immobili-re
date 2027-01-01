import { createAuditLog } from "@/lib/audit";
import { NextRequest, NextResponse } from "next/server";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant, type PortalTenantContext } from "@/lib/portal-tenant";
import { resolvePortalDocumentFile, servePortalFile } from "@/lib/portal-files";

/**
 * Consultation d'un document de la GED par le locataire (A221, 17/12/2026).
 * Session du portail vérifiée, document du locataire (société, locataire ou l'un de
 * ses baux, hors corbeille), dernière version relue dans le stockage à chaque
 * consultation — jamais l'URL signée de 24 h enregistrée au dépôt. `?dl=1` force le
 * téléchargement.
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
  const file = await resolvePortalDocumentFile(portal, id);
  if (!file) return NextResponse.json({ error: "Document introuvable" }, { status: 404 });

  const download = new URL(req.url).searchParams.get("dl") === "1";
  const response = await servePortalFile(file, portal.societyId, { download });
  if (response.ok) {
    // Une révocation ou un remplacement peut survenir pendant la lecture du stockage.
    const stillActive = await resolvePortalTenant(portal);
    const latest = stillActive && await resolvePortalDocumentFile(stillActive, id);
    if (!latest || latest.versionId !== file.versionId || latest.path !== file.path || latest.fileName !== file.fileName) {
      return NextResponse.json({ error: "Document introuvable" }, { status: 404 });
    }
    await createAuditLog({
      societyId: portal.societyId, action: "EXPORT", entity: "Document", entityId: id,
      details: { event: download ? "PORTAL_DOWNLOAD" : "PORTAL_VIEW", tenantId: portal.tenantId, result: "served" },
    });
  }
  return response;
}
