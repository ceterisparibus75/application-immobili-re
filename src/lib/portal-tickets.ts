import { prisma } from "@/lib/prisma";
import { createInternalNotification as createNotification } from "@/lib/notifications-internal";
import {
  createTicketSchema,
  createTicketMessageSchema,
  type CreateTicketInput,
  type CreateTicketMessageInput,
} from "@/validations/ticket";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";

/**
 * Tickets côté portail locataire — module serveur SANS "use server".
 *
 * Ces fonctions font confiance au `tenantId` reçu : elles ne doivent être
 * appelées que par les routes /api/portal/** après résolution du locataire
 * depuis la session portail (requirePortalTenant). Elles étaient auparavant
 * exportées depuis un fichier "use server", donc appelables par n'importe
 * quel client avec un tenantId arbitraire.
 */

// ── Generation numero de ticket ─────────────────────────────────

async function generateTicketNumber(societyId: string): Promise<string> {
  const currentYear = new Date().getFullYear();
  const count = await prisma.ticket.count({
    where: {
      societyId,
      createdAt: {
        gte: new Date(`${currentYear}-01-01`),
        lt: new Date(`${currentYear + 1}-01-01`),
      },
    },
  });
  const paddedNumber = String(count + 1).padStart(4, "0");
  return `TK-${currentYear}-${paddedNumber}`;
}

// ── Creation ticket depuis le portail locataire ──────────────────

export async function createTicketFromPortal(
  tenantId: string,
  societyId: string,
  input: CreateTicketInput
): Promise<ActionResult<{ id: string; ticketNumber: string }>> {
  try {
    const parsed = createTicketSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const data = parsed.data;

    // Verifier que le locataire appartient a la societe
    const tenant = await prisma.tenant.findFirst({
      where: { id: tenantId, societyId, isActive: true, deletedAt: null },
    });
    if (!tenant) return { success: false, error: "Locataire introuvable" };

    // Anti-IDOR : le lot signalé doit être un lot loué par ce locataire.
    if (data.lotId) {
      const leasesOnLot = await prisma.lease.count({
        where: {
          tenantId,
          societyId,
          deletedAt: null,
          OR: [{ lotId: data.lotId }, { leaseLots: { some: { lotId: data.lotId } } }],
        },
      });
      if (leasesOnLot === 0) return { success: false, error: "Lot introuvable" };
    }

    const ticketNumber = await generateTicketNumber(societyId);

    const ticket = await prisma.ticket.create({
      data: {
        societyId,
        tenantId,
        ticketNumber,
        subject: data.subject,
        description: data.description,
        category: data.category,
        priority: data.priority ?? "NORMALE",
        lotId: data.lotId ?? null,
        location: data.location ?? null,
      },
    });

    // Creer le premier message automatique
    const tenantName = tenant.entityType === "PERSONNE_MORALE"
      ? (tenant.companyName ?? tenant.email ?? "Locataire")
      : (`${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || (tenant.email ?? "Locataire"));

    await prisma.ticketMessage.create({
      data: {
        ticketId: ticket.id,
        authorType: "TENANT",
        authorId: tenantId,
        authorName: tenantName,
        content: data.description,
      },
    });

    // Notifier les gestionnaires de la societe
    const managers = await prisma.userSociety.findMany({
      where: { societyId, role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] } },
      select: { userId: true },
    });

    for (const manager of managers) {
      await createNotification({
        societyId,
        userId: manager.userId,
        type: "TICKET_CREATED",
        title: `Nouveau ticket : ${data.subject}`,
        message: `${tenantName} a cree le ticket ${ticketNumber}`,
        link: `/tickets/${ticket.id}`,
      });
    }

    revalidatePath("/tickets");
    return { success: true, data: { id: ticket.id, ticketNumber } };
  } catch (error) {
    console.error("[createTicketFromPortal]", error);
    return { success: false, error: "Erreur lors de la creation du ticket" };
  }
}

// ── Ajout de message depuis le portail locataire ─────────────────

export async function addTicketMessageFromPortal(
  tenantId: string,
  input: CreateTicketMessageInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const parsed = createTicketMessageSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const ticket = await prisma.ticket.findFirst({
      where: { id: parsed.data.ticketId, tenantId },
      include: { tenant: true },
    });
    if (!ticket) return { success: false, error: "Ticket introuvable" };
    if (ticket.status === "FERME") return { success: false, error: "Ce ticket est ferme" };

    const tenantName = ticket.tenant.entityType === "PERSONNE_MORALE"
      ? (ticket.tenant.companyName ?? "Locataire")
      : `${ticket.tenant.firstName ?? ""} ${ticket.tenant.lastName ?? ""}`.trim() || "Locataire";

    const message = await prisma.ticketMessage.create({
      data: {
        ticketId: ticket.id,
        authorType: "TENANT",
        authorId: tenantId,
        authorName: tenantName,
        content: parsed.data.content,
      },
    });

    // Reouvrir si le ticket etait en attente
    if (ticket.status === "EN_ATTENTE" || ticket.status === "RESOLU") {
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: { status: "EN_COURS" },
      });
    }

    // Notifier le gestionnaire assigne
    if (ticket.assignedToId) {
      await createNotification({
        societyId: ticket.societyId,
        userId: ticket.assignedToId,
        type: "TICKET_REPLY",
        title: `Reponse sur ${ticket.ticketNumber}`,
        message: `${tenantName} a repondu au ticket "${ticket.subject}"`,
        link: `/tickets/${ticket.id}`,
      });
    }

    revalidatePath(`/tickets/${ticket.id}`);
    return { success: true, data: { id: message.id } };
  } catch (error) {
    console.error("[addTicketMessageFromPortal]", error);
    return { success: false, error: "Erreur lors de l'ajout du message" };
  }
}

// ── Tickets du locataire (portail) ───────────────────────────────

export async function getPortalTickets(tenantId: string, societyId?: string) {
  return prisma.ticket.findMany({
    where: { tenantId, ...(societyId ? { societyId } : {}) },
    include: {
      _count: { select: { messages: true } },
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
}

export async function getPortalTicketById(tenantId: string, ticketId: string, societyId?: string) {
  return prisma.ticket.findFirst({
    where: { id: ticketId, tenantId, ...(societyId ? { societyId } : {}) },
    include: {
      messages: {
        orderBy: { createdAt: "asc" },
      },
    },
  });
}
