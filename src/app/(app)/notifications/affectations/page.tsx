import Link from "next/link";
import { headers } from "next/headers";
import { requirePageSocietyContext } from "@/lib/active-society";
import { prisma } from "@/lib/prisma";
import { ReadButton } from "./read-button";

import { HistoryFilters, historyView, type HistoryParams } from "./history-view";
const date = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris", dateStyle: "long", timeStyle: "medium",
});

export default async function AssignmentHistory({ searchParams }: {
  searchParams: Promise<HistoryParams>;
}) {
  const { societyId, userId } = await requirePageSocietyContext((await headers()).get("x-society-id"), {
    module: "dashboard", permission: "read",
  });
  const params = await searchParams;
  const { avant, apres } = params;
  const view = historyView(params);
  const { limit, filter } = view;
  const scope = { societyId, userId, type: "WORK_ITEM_ASSIGNED" } as const;
  // Resolve the anchor independently of read status: it can change in another tab.
  const anchor = avant && apres ? null : avant || apres;
  const cursor = !view.invalid && typeof anchor === "string" && anchor.length > 0 && anchor.length <= 100
    ? await prisma.notification.findFirst({ where: { ...scope, id: anchor }, select: { id: true, createdAt: true } })
    : null;
  const newer = Boolean(cursor && apres);
  const order = newer ? "asc" : "desc";
  const rows = view.invalid ? [] : await prisma.notification.findMany({
    where: {
      ...scope, ...view.where,
      ...(cursor ? { OR: [
        { createdAt: newer ? { gt: cursor.createdAt } : { lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: newer ? { gt: cursor.id } : { lt: cursor.id } },
      ] } : {}),
    },
    select: { id: true, title: true, message: true, createdAt: true, isRead: true, link: true },
    orderBy: [{ createdAt: order }, { id: order }], take: limit + 1,
  });
  const visible = rows.slice(0, limit);
  if (newer) visible.reverse();
  const hasNewer = newer ? rows.length > limit : Boolean(cursor);
  const hasOlder = newer || rows.length > limit;
  const unreadCount = visible.filter(row => !row.isRead).length;
  return <main className="mx-auto max-w-3xl space-y-5 p-5">
    <Link href="/notifications" className="text-sm underline">Notifications</Link>
    <h1 className="text-2xl font-bold">Historique de mes affectations</h1>
    <p>Lire un avis ne termine pas la tâche. La file affiche les tâches actuellement accessibles.</p>
    <Link className="inline-block text-sm underline" href="/a-traiter?volet=assignees">Mes tâches assignées</Link>
    <HistoryFilters view={view} />
    {!view.invalid && <p role="status" className="text-sm text-muted-foreground">
      {visible.length
        ? `Sur cette page · ${visible.length} avis, dont ${unreadCount} non lu${unreadCount > 1 ? "s" : ""}`
        : "Aucun avis sur cette page avec ces critères."}
      {cursor && <Link className="ml-2 underline" href={view.link(filter)}>Revenir au début</Link>}
    </p>}
    <ul className="divide-y">
      {visible.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div>
          <p className="font-semibold">{row.title} · {row.isRead ? "Lu" : "Non lu"}</p>
          <time className="text-sm text-muted-foreground" dateTime={row.createdAt.toISOString()}>{date.format(row.createdAt)}</time>
          {row.link ? <Link className="block py-2 text-sm underline" prefetch={false}
            href={row.link}>
            Vérifier cette tâche
          </Link> : <p className="text-sm">{row.message}</p>}
        </div>
        {row.link && <ReadButton id={row.id} societyId={societyId} read={row.isRead} />}
      </li>)}
    </ul>
    {visible.length > 0 && (hasNewer || hasOlder) && (
      <nav aria-label="Parcourir les avis" className="flex flex-wrap justify-between gap-4 text-sm underline">
        {hasNewer && <Link prefetch={false} className="py-3" href={view.link(filter, "apres", visible[0].id)}>Avis plus récents</Link>}
        {hasOlder && <Link prefetch={false} className="py-3" href={view.link(filter, "avant", visible[visible.length - 1].id)}>Avis plus anciens</Link>}
      </nav>
    )}
  </main>;
}
