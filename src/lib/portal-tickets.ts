import { createHash } from "node:crypto";
import { triggerEventWorkflows } from "@/lib/workflow-engine";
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

// Un nouvel envoi explicite garde son identifiant jusqu’à modification du texte
// ou réception de l’accusé. La clé primaire existante garantit l’unicité en base.
function submissionId(parts: string[]) {
  return "c" + createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);
}

// ── Creation ticket depuis le portail locataire ──────────────────

export async function createTicketFromPortal(
  tenantId: string,
  societyId: string,
  input: CreateTicketInput,
  attempt: string | null = null,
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

    const tenantName = tenant.entityType === "PERSONNE_MORALE"
      ? (tenant.companyName ?? tenant.email ?? "Locataire")
      : (`${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim() || (tenant.email ?? "Locataire"));

    const year = new Date().getUTCFullYear();
    const requestId = attempt ? submissionId(["ticket", societyId, tenantId, attempt, JSON.stringify(data)]) : null;
    const { ticket, ticketNumber, existing } = await prisma.$transaction(async (tx) => {
      // Numéro unique toutes sociétés confondues. Le verrou est libéré au commit.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(74144, ${year}::int)`;
      if (requestId) {
        const previous = await tx.ticket.findFirst({
          where: { id: requestId, societyId, tenantId }, select: { id: true, ticketNumber: true },
        });
        if (previous) return { ticket: previous, ticketNumber: previous.ticketNumber, existing: true };
      }
      const pattern = "^TK-" + year + "-[0-9]+$";
      const [row] = await tx.$queryRaw<{ next: bigint }[]>`
        SELECT COALESCE(MAX(substring("ticketNumber" FROM 9)::bigint), 0) + 1 AS next
        FROM "Ticket" WHERE "ticketNumber" ~ ${pattern}
      `;
      const ticketNumber = "TK-" + year + "-" + String(row.next).padStart(4, "0");
      const ticket = await tx.ticket.create({
        data: {
          ...(requestId ? { id: requestId } : {}),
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
      await tx.ticketMessage.create({
        data: {
          ticketId: ticket.id,
          authorType: "TENANT",
          authorId: tenantId,
          authorName: tenantName,
          content: data.description,
        },
      });

      return { ticket, ticketNumber, existing: false };
    });
    if (existing) return { success: true, data: { id: ticket.id, ticketNumber } };

    await triggerEventWorkflows("ticket.created", {
      societyId, entityType: "Ticket", entityId: ticket.id,
      entityData: { priority: data.priority, category: data.category },
    });

    try {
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

    } catch (error) {
      console.error("[ticket notifications]", error);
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
  societyId: string,
  input: CreateTicketMessageInput,
  attempt: string | null = null,
): Promise<ActionResult<{ id: string }>> {
  try {
    const parsed = createTicketMessageSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const ticket = await prisma.ticket.findFirst({
      where: { id: parsed.data.ticketId, tenantId, societyId },
      include: { tenant: true },
    });
    if (!ticket) return { success: false, error: "Ticket introuvable" };
    if (ticket.status === "FERME") return { success: false, error: "Ce ticket est ferme" };

    const tenantName = ticket.tenant.entityType === "PERSONNE_MORALE"
      ? (ticket.tenant.companyName ?? "Locataire")
      : `${ticket.tenant.firstName ?? ""} ${ticket.tenant.lastName ?? ""}`.trim() || "Locataire";

    const data = {
      ticketId: ticket.id, authorType: "TENANT" as const, authorId: tenantId,
      authorName: tenantName, content: parsed.data.content,
    };
    const requestId = attempt ? submissionId(["message", societyId, tenantId, ticket.id, attempt, parsed.data.content]) : null;
    const message = await prisma.$transaction(async tx => {
      if (requestId) {
        const inserted = await tx.ticketMessage.createMany({
          data: [{ ...data, id: requestId }], skipDuplicates: true,
        });
        if (!inserted.count) {
          const previous = await tx.ticketMessage.findFirst({
            where: { id: requestId, ticketId: ticket.id, authorType: "TENANT", authorId: tenantId },
            select: { id: true },
          });
          if (!previous) throw new Error("Accusé de réception introuvable");
          return { id: previous.id, existing: true };
        }
      }
      const id = requestId ?? (await tx.ticketMessage.create({ data })).id;
      if (ticket.status === "EN_ATTENTE" || ticket.status === "RESOLU") {
        await tx.ticket.update({
          where: { id: ticket.id },
          data: { status: "EN_COURS", resolvedAt: null, resolvedBy: null },
        });
      }
      return { id, existing: false };
    });
    if (message.existing) return { success: true, data: { id: message.id } };

    // Notifier le gestionnaire assigne
    if (ticket.assignedToId && await prisma.userSociety.findUnique({
      where: { userId_societyId: { userId: ticket.assignedToId, societyId } },
      select: { id: true },
    })) {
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
