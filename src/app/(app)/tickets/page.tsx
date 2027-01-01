import type { Metadata } from "next";
import { ClaimPlanner } from "./claim-planner";
import { getTickets } from "@/actions/ticket";

export const metadata: Metadata = { title: "Tickets locataires" };

import { TicketList } from "./ticket-list";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
} from "@/components/ui/card";
import { ArrowRight, FileText, MessageSquare, Users } from "lucide-react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { TenantEntityType } from "@/generated/prisma/client";
import { requirePageSocietyAccess } from "@/lib/active-society";

function tenantName(t: { entityType: TenantEntityType; companyName?: string | null; firstName?: string | null; lastName?: string | null }) {
  return t.entityType === "PERSONNE_MORALE"
    ? (t.companyName ?? "—")
    : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || "—";
}

function lastExchange(messages: { authorType: string; createdAt: Date }[]) {
  const [last, before] = messages;
  if (!last) return null;
  if (last.createdAt.getTime() === before?.createdAt.getTime()) return "ambiguous";
  return last.authorType === "TENANT" ? last.createdAt.getTime() : null;
}

async function loadTicketSnapshot(societyId: string) {
  const tickets = await getTickets(societyId);
  const byTenant = new Map<string, number>();
  for (const ticket of tickets) {
    if (ticket.tenantId && ["OUVERT", "EN_COURS", "EN_ATTENTE"].includes(ticket.status))
      byTenant.set(ticket.tenantId, (byTenant.get(ticket.tenantId) ?? 0) + 1);
  }
  return { tickets, byTenant, asOf: Date.now() };
}

export default async function TicketsPage() {
  const headersList = await headers();
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"));
  if (!societyId) redirect("/societes");

  const { tickets, byTenant, asOf } = await loadTicketSnapshot(societyId);

  const openCount = tickets.filter(t => t.status === "OUVERT" || t.status === "EN_COURS").length;
  const formatter = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris" });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Tickets locataires</h1>
        <p className="text-muted-foreground">{openCount} en statut ouvert ou en cours sur {tickets.length}</p>
      </div>

      <ClaimPlanner key={societyId} />

      {tickets.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center px-6 py-12 text-center">
            <MessageSquare className="h-12 w-12 text-muted-foreground/40 mb-4" />
            <p className="text-base font-medium">Aucun ticket ouvert</p>
            <p className="mt-2 max-w-xl text-sm text-muted-foreground">
              Les demandes créées depuis le portail locataire apparaîtront ici. Pour préparer ce flux, vérifiez les accès portail et les documents utiles aux locataires.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <Button asChild>
                <Link href="/locataires">
                  <Users className="h-4 w-4" />
                  Voir les locataires
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link href="/documents">
                  <FileText className="h-4 w-4" />
                  Préparer les documents
                </Link>
              </Button>
              <Button asChild variant="ghost">
                <Link href="/aide/automatisation">
                  Comprendre les tickets
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <TicketList asOf={asOf} key={`list-${societyId}`} tickets={tickets.map(ticket => ({
          id: ticket.id, ticketNumber: ticket.ticketNumber, subject: ticket.subject,
          priority: ticket.priority, status: ticket.status, category: ticket.category,
          lastMessage: ticket.messages[0]?.createdAt.getTime() ?? null,
          unassigned: ticket.assignedToId === null,
          consecutive: ticket.messages.length === 2 && ticket.messages.every(m => m.authorType === "TENANT") &&
            ticket.messages[0].createdAt.getTime() > ticket.messages[1].createdAt.getTime(),
          activeForTenant: byTenant.get(ticket.tenantId) ?? 0,
          tenantName: tenantName(ticket.tenant), lastTenant: lastExchange(ticket.messages), messages: ticket._count.messages,
          resolvedAt: ticket.resolvedAt?.getTime() ?? null,
          closedAt: ticket.closedAt?.getTime() ?? null,
          createdAt: ticket.createdAt.getTime(), createdLabel: formatter.format(ticket.createdAt),
        }))} />
      )}
    </div>
  );
}
