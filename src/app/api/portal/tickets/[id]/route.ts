import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getPortalTenant } from "@/lib/portal-tenant";
import { getPortalTicketById } from "@/lib/portal-tickets";

// GET — Detail du ticket avec messages
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const portal = await getPortalTenant();
    if (!portal) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
    const { id } = await params;

    // Ticket du seul locataire de la session (tenantId du JWT).
    const ticket = await getPortalTicketById(portal.tenantId, id, portal.societyId);
    if (!ticket) {
      return NextResponse.json({ error: "Ticket introuvable" }, { status: 404 });
    }

    // Marquer les messages du gestionnaire comme lus
    await prisma.ticketMessage.updateMany({
      where: { ticketId: ticket.id, authorType: "MANAGER", isRead: false },
      data: { isRead: true },
    });

    return NextResponse.json({ data: ticket });
  } catch {
    return NextResponse.json({ error: "Erreur lors du chargement de la demande" }, { status: 500 });
  }
}
