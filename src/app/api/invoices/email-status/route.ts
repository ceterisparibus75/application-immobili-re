import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { env } from "@/lib/env";
import {
  EMAIL_STATUS_BATCH_LIMIT,
  resendLastEventLookup,
  resolveInvoiceEmailStatuses,
} from "@/lib/invoice-email-status";

/**
 * Statuts de remise des courriels d'une page de factures, en un seul appel
 * (corps `{ ids: string[] }`, 200 au plus). Remplace l'appel par facture de la liste.
 */
export async function POST(req: NextRequest) {
  const context = await requireActiveSocietyRouteContext({ access: { module: "facturation", permission: "write" } });
  if (context instanceof NextResponse) return context;

  let ids: unknown;
  try {
    ids = ((await req.json()) as { ids?: unknown })?.ids;
  } catch {
    return NextResponse.json({ error: "Corps de requête invalide" }, { status: 400 });
  }
  if (
    !Array.isArray(ids) ||
    ids.length > EMAIL_STATUS_BATCH_LIMIT ||
    !ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64)
  ) {
    return NextResponse.json(
      { error: `Liste de factures invalide (${EMAIL_STATUS_BATCH_LIMIT} au plus)` },
      { status: 400 }
    );
  }

  try {
    const apiKey = env.RESEND_API_KEY;
    const statuses = await resolveInvoiceEmailStatuses({
      societyId: context.societyId,
      invoiceIds: ids as string[],
      lookup: apiKey ? resendLastEventLookup(new Resend(apiKey)) : null,
    });
    return NextResponse.json({ statuses });
  } catch (err) {
    console.error("[email-status]", err);
    return NextResponse.json({ statuses: {} });
  }
}
