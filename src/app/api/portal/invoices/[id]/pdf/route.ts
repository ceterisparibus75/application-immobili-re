import { isSocietyStoragePath } from "@/lib/society-storage";
import { NextRequest, NextResponse } from "next/server";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant, type PortalTenantContext } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { portalVisibleInvoiceWhere } from "@/lib/portal-invoices";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { reportError } from "@/lib/non-blocking-log";

/**
 * PDF d'une facture, d'un avoir ou d'une quittance vu par le locataire (18/12/2026).
 * - 401 sans session du portail valide (jeton absent, expiré, accès révoqué) ;
 * - 404 si le document n'est pas visible par le locataire de la session : autre
 *   locataire, autre société, brouillon (`portalVisibleInvoiceWhere`), sans fichier —
 *   même réponse dans tous les cas, sans révéler qu'il existe (anti-IDOR) ;
 * - 503 stockage non configuré, 404 fichier absent du stockage, 500 erreur imprévue
 *   (avant, toute erreur répondait 401, y compris une panne du stockage).
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let portal: PortalTenantContext | null;
  try {
    // Locataire de la session (tenantId du JWT) : actif, non supprimé, accès portail
    // non révoqué et email de session toujours habilité — jamais de recherche par email.
    portal = await resolvePortalTenant(await requirePortalAuth());
  } catch {
    portal = null;
  }
  if (!portal) return NextResponse.json({ error: "Accès non autorisé" }, { status: 401 });

  try {
    const { id } = await params;
    const invoice = await prisma.invoice.findFirst({
      // Société ET locataire de la session ; documents visibles (A222) : jamais un brouillon.
      where: { id, ...portalVisibleInvoiceWhere(portal.societyId, [portal.tenantId]) },
      select: { fileUrl: true, invoiceNumber: true },
    });
    if (!invoice?.fileUrl || !isSocietyStoragePath(invoice.fileUrl, portal.societyId)) return NextResponse.json({ error: "Document introuvable" }, { status: 404 });

    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseKey) {
      return NextResponse.json(
        { error: "Stockage non configuré : le fichier ne peut pas être ouvert pour le moment." },
        { status: 503 },
      );
    }

    const supabase = createClient(supabaseUrl, supabaseKey);
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
    const { data: blob, error } = await supabase.storage.from(bucket).download(invoice.fileUrl);
    if (error || !blob) return NextResponse.json({ error: "Fichier introuvable" }, { status: 404 });

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const fileName = `FACTURE-${invoice.invoiceNumber ?? id}.pdf`;
    return new NextResponse(bytes, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    reportError("portal/invoice-pdf", error, { tenantId: portal.tenantId });
    return NextResponse.json({ error: "Le document n'a pas pu être ouvert." }, { status: 500 });
  }
}
