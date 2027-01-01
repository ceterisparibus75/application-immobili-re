"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { sendTicketReplyToTenantEmail } from "@/lib/email";
import {
  createTicketMessageSchema,
  updateTicketSchema,
  type CreateTicketMessageInput,
  type UpdateTicketInput,
} from "@/validations/ticket";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { consumeEmailQuota } from "@/lib/email-quota";

// ── Actions gestionnaire (manager side) ──────────────────────────

export async function addTicketMessageFromManager(
  societyId: string,
  input: CreateTicketMessageInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = createTicketMessageSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const ticket = await prisma.ticket.findFirst({
      where: { id: parsed.data.ticketId, societyId },
    });
    if (!ticket) return { success: false, error: "Ticket introuvable" };

    const user = await prisma.user.findUnique({
      where: { id: context.userId },
      select: { name: true, email: true },
    });

    const message = await prisma.ticketMessage.create({
      data: {
        ticketId: ticket.id,
        authorType: "MANAGER",
        authorId: context.userId,
        authorName: user?.name ?? user?.email ?? "Gestionnaire",
        content: parsed.data.content,
      },
    });

    // Marquer le ticket en cours si il etait ouvert
    if (ticket.status === "OUVERT") {
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: { status: "EN_COURS", assignedToId: context.userId },
      });
    }

    // Email de notification au locataire (fire-and-forget)
    const tenantToNotify = await prisma.tenant.findFirst({
      where: { id: ticket.tenantId },
      select: { email: true, firstName: true, lastName: true, entityType: true, companyName: true },
    });
    if (tenantToNotify?.email && !(await consumeEmailQuota(societyId))) {
      const tName =
        tenantToNotify.entityType === "PERSONNE_MORALE"
          ? (tenantToNotify.companyName ?? "Locataire")
          : `${tenantToNotify.firstName ?? ""} ${tenantToNotify.lastName ?? ""}`.trim() || "Locataire";
      sendTicketReplyToTenantEmail({
        to: tenantToNotify.email,
        tenantName: tName,
        ticketNumber: ticket.ticketNumber,
        ticketSubject: ticket.subject,
        ticketId: ticket.id,
        managerName: user?.name ?? user?.email ?? "Votre gestionnaire",
      }).catch((err) => console.error("[addTicketMessageFromManager] Email locataire:", err));
    }

    revalidatePath(`/tickets/${ticket.id}`);
    revalidatePath("/tickets");
    revalidatePath("/a-traiter");
    return { success: true, data: { id: message.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[addTicketMessageFromManager]", error);
    return { success: false, error: "Erreur lors de l'ajout du message" };
  }
}

export async function updateTicket(
  societyId: string,
  input: UpdateTicketInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });

    const parsed = updateTicketSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const { id, ...data } = parsed.data;

    const ticket = await prisma.ticket.findFirst({
      where: { id, societyId },
    });
    if (!ticket) return { success: false, error: "Ticket introuvable" };

    const updateData: Record<string, unknown> = {};
    if (data.status !== undefined) {
      updateData.status = data.status;
      if (data.status !== "FERME") {
        updateData.closedAt = null;
        updateData.closedBy = null;
        if (data.status !== "RESOLU") {
          updateData.resolvedAt = null;
          updateData.resolvedBy = null;
        }
      }
      if (data.status === "RESOLU" && ticket.status !== "RESOLU") {
        updateData.resolvedAt = new Date();
        updateData.resolvedBy = context.userId;
      }
      if (data.status === "FERME") {
        updateData.closedAt = new Date();
        updateData.closedBy = context.userId;
      }
    }
    if (data.priority !== undefined) updateData.priority = data.priority;
    if (data.assignedToId && !(await prisma.userSociety.findUnique({
      where: { userId_societyId: { userId: data.assignedToId, societyId } },
      select: { id: true },
    }))) return { success: false, error: "Destinataire introuvable" };
    if (data.assignedToId !== undefined) updateData.assignedToId = data.assignedToId;

    await prisma.ticket.update({ where: { id }, data: updateData });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Ticket",
      entityId: id,
      details: { updatedFields: Object.keys(data) },
    });

    revalidatePath(`/tickets/${id}`);
    revalidatePath("/tickets");
    revalidatePath("/a-traiter");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateTicket]", error);
    return { success: false, error: "Erreur lors de la mise a jour" };
  }
}

export async function getTickets(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" });
  if (!context) return [];

  return prisma.ticket.findMany({
    where: { societyId },
    include: {
      tenant: {
        select: {
          id: true,
          entityType: true,
          companyName: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
      messages: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 2,
        select: { authorType: true, createdAt: true },
      },
      _count: { select: { messages: true } },
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
}

export async function getTicketById(societyId: string, ticketId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "patrimoine", permission: "read" });
  if (!context) return null;

  return prisma.ticket.findFirst({
    where: { id: ticketId, societyId },
    include: {
      tenant: {
        select: {
          id: true,
          entityType: true,
          companyName: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
        },
      },
      messages: {
        orderBy: { createdAt: "asc" },
      },
    },
  });
}
