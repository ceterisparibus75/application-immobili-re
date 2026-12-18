import { NextResponse } from "next/server";
import { getPortalSession } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { INVOICE_REMAINING_DUE_SELECT } from "@/lib/invoice-unpaid";
import { portalVisibleInvoiceWhere } from "@/lib/portal-invoices";
import { buildPortalTimeline } from "@/lib/portal-timeline";

/** Fenêtre de la chronologie : 6 mois. */
const WINDOW_MS = 180 * 24 * 60 * 60 * 1000;

/**
 * Chronologie « Activité récente » du tableau de bord du portail (A222, A223 —
 * 17/12/2026). Documents visibles par le locataire (`portalVisibleInvoiceWhere`,
 * jamais de brouillon), paiements datés de leur date réelle, tickets avec leurs
 * libellés uniques. Règles d'affichage : `src/lib/portal-timeline.ts`.
 */
export async function GET() {
  const session = await getPortalSession();
  if (!session) {
    return NextResponse.json({ error: { code: "UNAUTHORIZED", message: "Non authentifié" } }, { status: 401 });
  }

  // Locataire de la session (tenantId du JWT, accès portail actif) — jamais
  // de recherche par email, qui traverserait les sociétés.
  const portal = await resolvePortalTenant(session);
  if (!portal) {
    return NextResponse.json({ error: { code: "UNAUTHORIZED", message: "Accès portail révoqué ou invalide" } }, { status: 401 });
  }
  const tenantScope = { tenantId: portal.tenantId, societyId: portal.societyId };
  const now = new Date();
  const since = new Date(now.getTime() - WINDOW_MS);

  const [leases, invoices, tickets] = await Promise.all([
    prisma.lease.findMany({
      where: { ...tenantScope, status: "EN_COURS", deletedAt: null },
      select: { id: true, startDate: true, lot: { select: { number: true, building: { select: { name: true } } } } },
    }),
    // Documents émis dans la fenêtre, ou plus anciens mais payés dans la fenêtre.
    prisma.invoice.findMany({
      where: {
        ...portalVisibleInvoiceWhere(portal.societyId, [portal.tenantId]),
        OR: [{ issueDate: { gte: since } }, { payments: { some: { paidAt: { gte: since } } } }],
      },
      select: {
        ...INVOICE_REMAINING_DUE_SELECT,
        id: true,
        invoiceNumber: true,
        invoiceType: true,
        status: true,
        issueDate: true,
        dueDate: true,
        payments: { select: { id: true, amount: true, paidAt: true, collectedByAgency: true } },
      },
      orderBy: { issueDate: "desc" },
      take: 40,
    }),
    prisma.ticket.findMany({
      where: tenantScope,
      select: { id: true, subject: true, status: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
  ]);

  return NextResponse.json({ data: buildPortalTimeline({ leases, invoices, tickets, since, now }) });
}
