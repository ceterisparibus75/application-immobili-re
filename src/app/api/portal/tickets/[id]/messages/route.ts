import { NextResponse } from "next/server";
import { getPortalTenant } from "@/lib/portal-tenant";
import { addTicketMessageFromPortal } from "@/lib/portal-tickets";

// POST — Ajouter un message au ticket
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const portal = await getPortalTenant();
    if (!portal) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    const { id: ticketId } = await params;

    const body = (await request.json().catch(() => null)) as { content?: unknown } | null;
    const content = typeof body?.content === "string" ? body.content.trim() : "";
    if (!content) {
      return NextResponse.json({ error: "Le message est requis" }, { status: 400 });
    }

    // Locataire de la session (tenantId du JWT) — le ticket doit lui appartenir.
    const result = await addTicketMessageFromPortal(portal.tenantId, portal.societyId, { ticketId, content });
    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    return NextResponse.json({ data: result.data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Erreur lors de l'envoi du message" }, { status: 500 });
  }
}
