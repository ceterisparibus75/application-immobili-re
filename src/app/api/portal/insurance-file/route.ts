import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { reportError } from "@/lib/non-blocking-log";
import { isTenantInsurancePath } from "@/lib/tenant-insurance";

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

  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ error: "Stockage non configuré" }, { status: 500 });
  }

  const tenant = await prisma.tenant.findFirst({
    where: { id: tenantId, societyId },
    select: { insuranceStoragePath: true },
  });
  const path = tenant?.insuranceStoragePath;
  if (!isTenantInsurancePath(path, tenantId)) {
    return NextResponse.json({ error: "Aucune attestation déposée" }, { status: 404 });
  }

  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await supabase.storage.from(env.SUPABASE_STORAGE_BUCKET ?? "documents").download(path);
  if (error || !data) {
    reportError("portal/insurance-file.download", error ?? new Error("Fichier absent"), { tenantId });
    return NextResponse.json({ error: "Attestation introuvable" }, { status: 404 });
  }

  return new NextResponse(Buffer.from(await data.arrayBuffer()), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="attestation-assurance.pdf"',
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
