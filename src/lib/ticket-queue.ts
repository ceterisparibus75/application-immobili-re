import type { Prisma } from "@/generated/prisma/client";

export function ticketQueueWhere(societyId: string): Prisma.TicketWhereInput {
  return {
    societyId,
    OR: [
      { status: { in: ["OUVERT", "EN_ATTENTE"] } },
      { status: "EN_COURS", messages: { some: { authorType: "TENANT" } } },
    ],
  };
}

export const ticketQueueSelect = {
  status: true,
  messages: {
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 2,
    select: { id: true, authorType: true, createdAt: true },
  },
} satisfies Prisma.TicketSelect;

type Ticket = Prisma.TicketGetPayload<{ select: typeof ticketQueueSelect }>;

export function ticketSignal(ticket: Ticket) {
  const [last, previous] = ticket.messages;
  const ambiguous = last && last.createdAt.getTime() === previous?.createdAt.getTime();
  const reply = last?.authorType === "TENANT" || ambiguous;
  if (ticket.status !== "OUVERT" && ticket.status !== "EN_ATTENTE" &&
      !(ticket.status === "EN_COURS" && reply)) return null;
  return {
    ticketRevision: JSON.stringify([ticket.status, last?.id, previous?.id]),
    replyAt: reply ? last.createdAt : undefined,
    label: ambiguous ? "Échanges simultanés à vérifier" : reply ? "Réponse à vérifier" : "",
  };
}
