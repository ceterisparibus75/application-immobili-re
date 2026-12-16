import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { reportError } from "@/lib/non-blocking-log";
import { isTenantInsurancePath } from "@/lib/tenant-insurance";

/**
 * Lecture serveur d'une attestation d'assurance (17/12/2026), commune au portail
 * (`/api/portal/insurance-file`) et à la fiche du locataire
 * (`/api/tenants/<id>/insurance-file`). L'appelant a déjà vérifié l'accès au
 * locataire ; seul un chemin `insurance/<tenantId>/…` de CE locataire est servi.
 */
export async function serveTenantInsuranceFile(
  tenantId: string,
  storagePath: string | null | undefined,
  scope: string,
): Promise<NextResponse> {
  if (!isTenantInsurancePath(storagePath, tenantId)) {
    return NextResponse.json({ error: "Aucune attestation déposée" }, { status: 404 });
  }
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ error: "Stockage non configuré" }, { status: 500 });
  }

  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await supabase.storage
    .from(env.SUPABASE_STORAGE_BUCKET ?? "documents")
    .download(storagePath);
  if (error || !data) {
    reportError(`${scope}.download`, error ?? new Error("Fichier absent"), { tenantId });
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
