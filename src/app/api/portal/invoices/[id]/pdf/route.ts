import { NextRequest, NextResponse } from "next/server";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { portalVisibleInvoiceWhere } from "@/lib/portal-invoices";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requirePortalAuth();
    const { id } = await params;

    // Locataire de la session (tenantId du JWT) : actif, non supprimé, accès portail
    // non révoqué et email de session toujours habilité — jamais de recherche par email.
    const portal = await resolvePortalTenant(session);
    const tenant = portal ? { id: portal.tenantId, societyId: portal.societyId } : null;
    if (!tenant) return new NextResponse(null, { status: 404 });

    const invoice = await prisma.invoice.findFirst({
      // Documents visibles par le locataire (A222) : jamais un brouillon.
      where: { id, ...portalVisibleInvoiceWhere(tenant.societyId, [tenant.id]) },
      select: { fileUrl: true, invoiceNumber: true },
    });

    if (!invoice?.fileUrl) {
      return new NextResponse(null, { status: 404 });
    }

    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseKey) return new NextResponse(null, { status: 503 });

    const supabase = createClient(supabaseUrl, supabaseKey);
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";

    const { data: blob, error } = await supabase.storage.from(bucket).download(invoice.fileUrl);
    if (error || !blob) return new NextResponse(null, { status: 404 });

    const ab = await blob.arrayBuffer();
    return new NextResponse(ab, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="FACTURE-${invoice.invoiceNumber}.pdf"`,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch {
    return new NextResponse(null, { status: 401 });
  }
}
