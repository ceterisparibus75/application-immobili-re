import { parisDaysBetween, formatDateFr } from "@/lib/paris-date";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { CheckSquare, Inbox } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { getFullSession } from "@/lib/auth-session";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { getEffectivePermissions } from "@/lib/permissions";
import {
  fetchWorkItems,
  isWorkItemOpen,
  WORK_ITEM_TYPE_CONFIG,
  type WorkItem,
  type WorkItemUrgency,
} from "@/lib/work-queue";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { WorkItemRow, type WorkItemRowData } from "./_components/work-item-row";

export const metadata: Metadata = { title: "À traiter" };

function dueLabel(dueDate: Date | null, now: Date): { label: string; tone: "danger" | "warning" | "neutral" } | null {
  if (!dueDate) return null;
  const days = parisDaysBetween(now, dueDate);
  if (days < 0) return { label: `Échu depuis ${-days} j`, tone: "danger" };
  if (days === 0) return { label: "Échéance aujourd'hui", tone: "danger" };
  if (days <= 30) return { label: `Dans ${days} j`, tone: "warning" };
  return { label: formatDateFr(dueDate), tone: "neutral" };
}

function amountLabel(amountCents: number | null): string | null {
  if (amountCents === null) return null;
  return (amountCents / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
}

function toRowData(item: WorkItem, now: Date, currentUserId: string): WorkItemRowData {
  const due = dueLabel(item.dueDate, now);
  return {
    itemKey: item.itemKey,
    type: item.type,
    typeLabel: WORK_ITEM_TYPE_CONFIG[item.type].label,
    title: item.title,
    subtitle: item.subtitle,
    href: item.href,
    urgency: item.urgency,
    dueLabel: due?.label ?? null,
    dueTone: due?.tone ?? "neutral",
    amountLabel: amountLabel(item.amountCents),
    personalStatus: item.personalStatus,
    personalReason: item.personalReason,
    assignmentId: item.assignedTo?.id ?? null,
    assignedToName: item.assignedTo?.name ?? null,
    assignedToMe: item.assignedTo?.userId === currentUserId,
  };
}

const URGENCY_SECTIONS: { urgency: WorkItemUrgency; title: string; description: string }[] = [
  { urgency: "urgent", title: "Urgent", description: "Factures échues et tickets urgents" },
  { urgency: "action", title: "À planifier", description: "Échéances et validations à traiter" },
  { urgency: "info", title: "Pour information", description: "" },
];

export default async function WorkQueuePage({
  searchParams,
}: {
  searchParams: Promise<{ inclus?: string; page?: string }>;
}) {
  const headersList = await headers();
  // WQ-9 (revue 26/12/2026) : même garde que /api/work-queue/count
  // (dashboard:read) — page et badge ne doivent pas diverger.
  const societyId = await requirePageSocietyAccess(headersList.get("x-society-id"), {
    module: "dashboard",
    permission: "read",
  });
  const session = await getFullSession();
  if (!session?.user) redirect("/login");
  const userId = session.user.id;

  const [items, effective, memberships, society] = await Promise.all([
    fetchWorkItems(societyId, userId),
    getEffectivePermissions(userId, societyId),
    prisma.userSociety.findMany({
      where: { societyId },
      select: { userId: true, user: { select: { id: true, name: true, email: true } } },
    }),
    // WQ-6 : le propriétaire de la société n'a pas de ligne UserSociety —
    // on le récupère pour l'inclure dans les membres assignables.
    prisma.society.findUnique({
      where: { id: societyId },
      select: { ownerId: true, proprietaire: { select: { userId: true } } },
    }),
  ]);

  const permissions = effective?.permissions ?? null;
  const members = memberships.map((m) => ({
    id: m.userId,
    name: m.user.name ?? m.user.email ?? "Utilisateur",
  }));
  // WQ-6 / NOUVEAU-1 : le propriétaire de la société n'a pas de ligne
  // UserSociety — on ajoute ownerId ET proprietaire.userId (les deux peuvent
  // exister et différer, fetchSocietyAccess traite les deux comme owner).
  const ownerIds = [...new Set([society?.ownerId, society?.proprietaire?.userId].filter((id): id is string => Boolean(id)))];
  for (const ownerId of ownerIds) {
    if (members.some((m) => m.id === ownerId)) continue;
    const owner = await prisma.user.findUnique({
      where: { id: ownerId },
      select: { id: true, name: true, email: true },
    });
    if (owner) {
      members.push({ id: owner.id, name: owner.name ?? owner.email ?? "Propriétaire" });
    }
  }

  const now = new Date();
  const open = items.filter(isWorkItemOpen);
  const closed = items.filter((item) => !isWorkItemOpen(item));
  const params = await searchParams;
  const showClosed = params.inclus === "traites" && closed.length > 0;
  const size = 50;
  const totalPages = Math.ceil((open.length + (showClosed ? closed.length : 0)) / size);
  const requested = Number(params.page);
  const page = Math.max(1, Math.min(totalPages, Number.isSafeInteger(requested) ? requested : 1));
  const start = (page - 1) * size;
  const visibleOpen = open.slice(start, start + size);
  const visibleClosed = closed.slice(Math.max(0, start - open.length), Math.max(0, start + size - open.length));
  const pageLink = (n: number) => `/a-traiter?page=${n}${showClosed ? "&inclus=traites" : ""}`;

  const canAct = (item: WorkItem) =>
    Boolean(permissions?.[item.sourceModule]?.includes("write"));

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">
            À traiter
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {open.length} tâche{open.length > 1 ? "s" : ""} ouverte{open.length > 1 ? "s" : ""} dans cette société
          </p>
        </div>
        {closed.length > 0 && (
          <Link
            href={showClosed ? "/a-traiter" : `/a-traiter?inclus=traites&page=${Math.floor(open.length / size) + 1}#traites`}
            className="text-sm text-muted-foreground hover:text-foreground underline underline-offset-4"
          >
            {showClosed ? "Masquer les traités" : `Voir mes traités/ignorés (${closed.length})`}
          </Link>
        )}
      </div>

      {open.length === 0 && !showClosed && (
        <Card className="border-0 shadow-brand bg-card rounded-xl">
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-success-soft">
              <CheckSquare className="h-6 w-6 text-success" />
            </div>
            <p className="font-medium">Rien à traiter pour le moment</p>
            <p className="text-sm text-muted-foreground max-w-md">
              Les factures échues, révisions à valider, baux et diagnostics expirant,
              tickets ouverts et candidatures actives apparaîtront ici automatiquement.
            </p>
          </CardContent>
        </Card>
      )}

      {URGENCY_SECTIONS.map((section) => {
        const sectionItems = visibleOpen.filter((item) => item.urgency === section.urgency);
        if (sectionItems.length === 0) return null;
        return (
          <Card key={section.urgency} className="border-0 shadow-brand bg-card rounded-xl">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base font-semibold text-[var(--color-brand-deep)]">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-warning-soft">
                  <Inbox className="h-4 w-4 text-warning" />
                </div>
                {section.title}
                <span className="ml-auto inline-flex text-xs font-semibold px-2 py-0.5 rounded-full bg-warning-soft text-warning">
                  {sectionItems.length}
                </span>
              </CardTitle>
              {section.description && (
                <p className="text-xs text-muted-foreground">{section.description}</p>
              )}
            </CardHeader>
            <CardContent className="space-y-1">
              {sectionItems.map((item) => (
                <WorkItemRow
                  key={item.itemKey}
                  societyId={societyId}
                  item={toRowData(item, now, userId)}
                  canAct={canAct(item)}
                  members={members}
                />
              ))}
            </CardContent>
          </Card>
        );
      })}

      {showClosed && visibleClosed.length > 0 && (
        <Card id="traites" className="border-0 shadow-brand bg-card rounded-xl">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold text-[var(--color-brand-deep)]">
              Mes traités et ignorés
            </CardTitle>
            <p className="text-xs text-muted-foreground">
              États personnels — ils ne masquent pas ces items pour les autres membres.
            </p>
          </CardHeader>
          <CardContent className="space-y-1">
            {visibleClosed.map((item) => (
              <WorkItemRow
                key={item.itemKey}
                societyId={societyId}
                item={toRowData(item, now, userId)}
                canAct={canAct(item)}
                members={members}
              />
            ))}
          </CardContent>
        </Card>
      )}
      {totalPages > 1 && (
        <nav aria-label="Pagination des tâches" className="flex items-center justify-center gap-5 text-sm">
          {page > 1 && <Link className="underline" href={pageLink(page - 1)}>Précédente</Link>}
          <span>Page {page} sur {totalPages}</span>
          {page < totalPages && <Link className="underline" href={pageLink(page + 1)}>Suivante</Link>}
        </nav>
      )}
    </div>
  );
}
