import { parisDaysBetween, formatDateFr } from "@/lib/paris-date";
import { PersonalFilters, personalView, type PersonalParams } from "./personal-view";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { CheckSquare, Inbox } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { getFullSession } from "@/lib/auth-session";
import { requirePageSocietyAccess } from "@/lib/active-society";
import { getEffectivePermissions, hasMinRole, resolveModulePermissions } from "@/lib/permissions";
import {
  fetchWorkItems,
  canExecuteWorkItem,
  canReceiveWorkItem,
  isWorkItemOpen,
  WORK_ITEM_TYPE_CONFIG,
  type WorkItem,
  type WorkItemUrgency,
} from "@/lib/work-queue";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Suspense } from "react";
import { assignmentVersion } from "@/lib/assignment-version";
import { QueueRefresh } from "./_components/queue-refresh";
import { WorkExecution } from "./_components/work-execution";
import { WorkPanel } from "./_components/work-panel";
import { QueueFreshness } from "./_components/queue-freshness";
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
    ticketRevision: item.ticketRevision,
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
  { urgency: "urgent", title: "Urgent", description: "Retards, envois en échec et traitements à reprendre" },
  { urgency: "action", title: "À planifier", description: "Échéances, contrôles et opérations à terminer" },
  { urgency: "info", title: "Pour information", description: "" },
];

const groups = {
  facturation: "Facturation",
  banque: "Banque",
  charges: "Charges",
  imports: "Imports",
  rgpd: "RGPD",
  locatif: "Location et patrimoine",
};

function workGroup({ type }: WorkItem): keyof typeof groups {
  if (type.startsWith("invoice_")) return "facturation";
  if (type.startsWith("import_")) return "imports";
  if (type === "gdpr_request") return "rgpd";
  if (type === "bank_reconcile") return "banque";
  if (type === "charge_review") return "charges";
  return "locatif";
}

export default async function WorkQueuePage({
  searchParams,
}: {
  searchParams: Promise<PersonalParams & { inclus?: string; page?: string; volet?: string; action?: string; affectation?: string }>;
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
      where: { societyId, user: { isActive: true } },
      select: { userId: true, role: true, modulePermissions: true, user: { select: { id: true, name: true, email: true } } },
    }),
    // WQ-6 : le propriétaire de la société n'a pas de ligne UserSociety —
    // on le récupère pour l'inclure dans les membres assignables.
    prisma.society.findUnique({
      where: { id: societyId },
      select: { ownerId: true, proprietaire: { select: { userId: true } } },
    }),
  ]);

  const permissions = effective?.permissions ?? null;
  const owners = new Set([society?.ownerId, society?.proprietaire?.userId].filter((id): id is string => !!id));
  const members = memberships.map(m => ({
    id: m.userId,
    name: m.user.name || m.user.email || "Utilisateur",
    access: { role: m.role, permissions: resolveModulePermissions(m.role, m.modulePermissions) },
  }));
  // Un propriétaire peut aussi avoir une ligne d’adhésion moins permissive.
  const missing = [...owners].filter(id => !members.some(m => m.id === id));
  const extraOwners = missing.length ? await prisma.user.findMany({
    where: { id: { in: missing }, isActive: true }, select: { id: true, name: true, email: true },
  }) : [];
  function recipients(item: WorkItem) {
    return [
      ...members.filter(m => owners.has(m.id) || canReceiveWorkItem(m.access, item.type))
        .map(({ id, name }) => ({ id, name })),
      ...extraOwners.map(o => ({ id: o.id, name: o.name || o.email || "Propriétaire" })),
    ];
  }

  const now = new Date();
  const params = await searchParams;
  const counts = new Map<string, number>();
  for (const item of items) {
    const group = workGroup(item);
    counts.set(group, (counts.get(group) ?? 0) + Number(isWorkItemOpen(item)));
  }
  const mine = items.filter(item => item.assignedTo?.userId === userId);
  const openMine = mine.filter(isWorkItemOpen);
  const assigned = openMine.length;
  const version = assignmentVersion(societyId, userId, openMine.map(item => item.itemKey));
  const group = params.volet && (params.volet === "assignees" || counts.has(params.volet)) ? params.volet : null;
  // An assignment notification targets one occurrence, independently of any old view filters.
  const view = personalView(group === "assignees" && !params.affectation ? params : {}, now, groups);
  const suffix = group ? `&volet=${group}${view.suffix}` : "";
  const filtered = group === "assignees" ? mine.filter(item => view.matches(item, workGroup(item))) : group ? items.filter(item => workGroup(item) === group) : items;
  const open = filtered.filter(isWorkItemOpen);
  const closed = filtered.filter((item) => !isWorkItemOpen(item));
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const showClosed = params.inclus === "traites" && closed.length > 0;
  const size = view.size;
  const totalPages = Math.ceil((open.length + (showClosed ? closed.length : 0)) / size);
  // Un ancien avis ne peut pas ouvrir une nouvelle occurrence de la même tâche.
  const occurrence = group === "assignees" && typeof params.affectation === "string" && params.affectation
    ? params.affectation : undefined;
  const targetIndex = occurrence ? openMine.findIndex(item =>
    item.assignedTo?.id === occurrence && canExecuteWorkItem(effective, item.type)) : -1;
  const requested = targetIndex >= 0 ? Math.floor(targetIndex / size) + 1 : Number(params.page);
  const page = Math.max(1, Math.min(totalPages, Number.isSafeInteger(requested) ? requested : 1));
  const start = (page - 1) * size;
  const visibleOpen = open.slice(start, start + size);
  const visibleClosed = closed.slice(Math.max(0, start - open.length), Math.max(0, start + size - open.length));
  const pageLink = (n: number) => `/a-traiter?page=${n}${showClosed ? "&inclus=traites" : ""}${suffix}`;

  const canAct = (item: WorkItem) =>
    Boolean(permissions?.[item.sourceModule]?.includes("write"));

  const canPay = Boolean(effective?.role && hasMinRole(effective.role, "COMPTABLE") &&
    permissions?.facturation?.includes("read") && permissions.facturation.includes("write"));
  const canRemind = Boolean(effective?.role && hasMinRole(effective.role, "GESTIONNAIRE") && permissions?.relances?.includes("write"));
  const canExecute = (item: WorkItem) => canExecuteWorkItem(effective, item.type);
  const back = pageLink(page);
  const panelKey = occurrence ?? params.action;
  const selected = occurrence ? openMine[targetIndex] : open.find(item => item.itemKey === params.action && canExecute(item));
  function actionHref(item: WorkItem) {
    if (!canExecute(item)) return;
    return `${back}&action=${encodeURIComponent(item.itemKey)}`;
  }

  return (
    <div data-queue-list="" className="space-y-6 max-w-5xl">
      {process.env.MG_SHARED_RECEIPTS==="1" && await (await import("../banque/factures-fournisseurs/reception-commune")).receptionCommune(societyId,true)}
      <QueueRefresh key={version} version={version} societyId={societyId} assigned={assigned} panel={Boolean(panelKey)} />
      {panelKey && <WorkPanel key={panelKey} title={selected?.title ?? "Tâche sortie de la file"}
        description={selected?.subtitle ?? "Cette tâche ne figure plus dans votre liste ouverte."}
        back={back} compact={!selected || ["invoice_overdue", "lease_expiring", "rent_revision"].includes(selected.type)}>
        {selected ? <Suspense fallback={<p role="status">Chargement du dossier…</p>}>
          <WorkExecution item={selected} societyId={societyId} back={back} canPay={canPay} canRemind={canRemind}
            canSeeBalance={Boolean(permissions?.locataires?.includes("read"))} />
        </Suspense> : <Link className="underline" replace scroll={false} href={back}>Revenir aux tâches</Link>}
      </WorkPanel>}
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-brand-deep)]">
            À traiter
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {total} tâche{total > 1 ? "s" : ""} ouverte{total > 1 ? "s" : ""} dans cette société
          </p>
          {group === "assignees" && !panelKey && (
            <>
              <QueueFreshness societyId={societyId} assigned={assigned} at={now.toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris" })} />
              <Link href="/notifications/affectations" prefetch={false} className="inline-block py-2 text-sm underline">
                Historique de mes affectations
              </Link>
            </>
          )}
        </div>
        {closed.length > 0 && (
          <Link
            href={showClosed ? (group ? `/a-traiter?volet=${group}${view.suffix}` : "/a-traiter") : `/a-traiter?inclus=traites&page=${Math.floor(open.length / size) + 1}${suffix}#traites`}
            className="text-sm text-muted-foreground hover:text-foreground underline underline-offset-4"
          >
            {showClosed ? "Masquer les traités" : `Voir mes traités/ignorés (${closed.length})`}
          </Link>
        )}
      </div>

      <nav aria-label="Filtrer les tâches" className="flex flex-wrap gap-2">
          {[["", "Toutes"], ["assignees", "Mes tâches assignées"], ...Object.entries(groups).filter(([id]) => counts.has(id))].map(([id, label]) => (
            <Link key={id} href={id ? `/a-traiter?volet=${id}` : "/a-traiter"} prefetch={false}
              aria-current={(group ?? "") === id ? "page" : undefined}
              className="rounded-full border px-3 py-1.5 text-sm hover:bg-muted aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground">
              {label} ({id === "assignees" ? assigned : id ? counts.get(id) : total})
            </Link>
          ))}
      </nav>
      {group === "assignees" && !panelKey && (
        <PersonalFilters view={view} count={open.length} total={assigned} includeClosed={showClosed} />
      )}
      {open.length === 0 && !showClosed && (
        <Card className="border-0 shadow-brand bg-card rounded-xl">
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-success-soft">
              <CheckSquare className="h-6 w-6 text-success" />
            </div>
            <p className="font-medium">{view.filtered ? "Aucune tâche ouverte avec ces filtres" : "Rien à traiter pour le moment"}</p>
            <p className="text-sm text-muted-foreground max-w-md">
              {view.filtered ? "Modifiez les filtres ou réinitialisez la vue." : group === "assignees" ? "Aucune tâche ouverte ne vous est assignée." : group ? "Aucune tâche ouverte dans ce volet." : "Les nouvelles tâches apparaîtront ici automatiquement."}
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
                  actionHref={actionHref(item)}
                  actionLabel={item.type === "invoice_overdue" && !(canPay && canRemind)
                    ? canPay ? "Enregistrer un paiement" : "Relancer" : undefined}
                  members={recipients(item)}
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
                members={recipients(item)}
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
