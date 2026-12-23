import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { env } from "@/lib/env";
import { resendLastEventLookup, resolveInvoiceEmailStatuses } from "@/lib/invoice-email-status";

/**
 * Statut de remise du courriel d'une facture. La liste des factures utilise l'appel groupé
 * `POST /api/invoices/email-status` ; cette route reste pour un appel unitaire.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const context = await requireActiveSocietyRouteContext({ access: { module: "facturation", permission: "read" } });
    if (context instanceof NextResponse) return context;

    const apiKey = env.RESEND_API_KEY;
    const statuses = await resolveInvoiceEmailStatuses({
      societyId: context.societyId,
      invoiceIds: [id],
      lookup: apiKey ? resendLastEventLookup(new Resend(apiKey)) : null,
    });
    const status = statuses[id];
    if (!status) return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });
    return NextResponse.json(status);
  } catch (err) {
    console.error("[email-status]", err);
    return NextResponse.json({ status: null, label: null });
  }
}
