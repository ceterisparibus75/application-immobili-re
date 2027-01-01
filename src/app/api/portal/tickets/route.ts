import { NextResponse } from "next/server";
import { getPortalTenant } from "@/lib/portal-tenant";
import { createTicketFromPortal, getPortalTickets } from "@/lib/portal-tickets";
import { createTicketSchema } from "@/validations/ticket";

// GET — Liste des tickets du locataire
export async function GET() {
  try {
    // Locataire de la session portail (tenantId du JWT, accès actif) — jamais
    // une recherche par email, qui traverserait les sociétés.
    const portal = await getPortalTenant();
    if (!portal) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const tickets = await getPortalTickets(portal.tenantId, portal.societyId);
    return NextResponse.json({ data: tickets });
  } catch {
    return NextResponse.json({ error: "Erreur lors du chargement des demandes" }, { status: 500 });
  }
}

// POST — Creer un ticket
export async function POST(request: Request) {
  try {
    const portal = await getPortalTenant();
    if (!portal) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const attempt = request.headers.get("Idempotency-Key");
    if (attempt !== null && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(attempt)) {
      return NextResponse.json({ error: "Référence de demande invalide" }, { status: 400 });
    }
    const body = await request.json().catch(() => null);
    const parsed = createTicketSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.errors.map((e) => e.message).join(", ") },
        { status: 400 }
      );
    }

    const result = await createTicketFromPortal(portal.tenantId, portal.societyId, parsed.data, attempt);
    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    return NextResponse.json({ data: result.data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Erreur lors de la création de la demande" }, { status: 500 });
  }
}
