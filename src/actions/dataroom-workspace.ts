"use server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { dataroomTier } from "@/lib/dataroom-entitlements";
import { followUp, presentation, readWorkspace } from "@/lib/dataroom-workspace";
import { externalGroups } from "@/lib/dataroom-policy";
import { visiblePieces, visionSelect } from "@/lib/dataroom-vision";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
const input = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("followUp"), id: z.string().uuid(), value: followUp.nullable() }),
  z.object({ kind: z.literal("settings"), value: presentation }),
  z.object({
    kind: z.literal("comment"),
    documentId: z.string().min(1),
    body: z.string().trim().min(1).max(1500),
    owner: z.string().trim().max(100),
    due: z.union([z.literal(""), z.string().date()]),
  }),
  z.object({ kind: z.literal("toggle"), id: z.string().uuid() }),
]);
const policy = { minRole: "GESTIONNAIRE", module: "documents", permission: "write" } as const;
export async function saveWorkspace(societyId: string, id: string, revision: number, data: unknown) {
  const { userId } = await requireSocietyActionContext(societyId, policy);
  const op = input.parse(data);
  const tier = await dataroomTier(societyId);
  if (tier === "PRO") throw Error("Business requis");
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE id=${id} AND "societyId"=${societyId} FOR UPDATE`;
    const row = await tx.dataroom.findFirstOrThrow({ where: { id, societyId }, select: { workspace: true } });
    const cfg = readWorkspace(row.workspace);
    if (cfg.revision !== revision) throw Error("Actualisez le dossier");
    if (op.kind === "followUp") {
      const remaining = cfg.followUps.filter((f) => f.id !== op.id);
      if (op.value) {
        if (op.value.id !== op.id || remaining.length >= 100) throw Error("Relance invalide");
        const invite = await tx.dataroomInvitation.findFirstOrThrow({
          where: {
            id: op.id,
            dataroomId: id,
            revokedAt: null,
            delivery: "SENT",
            openedAt: { not: null },
            expiresAt: { gt: new Date() },
            reminderCount: { lt: 3 },
            bids: { none: {} },
            room: {
              societyId,
              status: "ACTIF",
              expiresAt: { gt: new Date() },
              society: { isDemo: false, isActive: true },
            },
          },
          select: { groupId: true, room: { select: { groups: true, templateKey: true } } },
        });
        if (!externalGroups(invite.room).some((g) => g.id === invite.groupId))
          throw Error("Groupe indisponible");
        remaining.push(op.value);
      }
      cfg.followUps = remaining;
    } else if (op.kind === "settings") {
      cfg.presentation =
        tier === "ENTERPRISE" ? op.value : { ...cfg.presentation, tracking: op.value.tracking };
    } else if (op.kind === "comment") {
      if (cfg.comments.length >= 500) throw Error("Limite atteinte");
      await tx.dataroomDocument.findFirstOrThrow({
        where: { dataroomId: id, documentId: op.documentId, document: { societyId, deletedAt: null } },
        select: { id: true },
      });
      cfg.comments.unshift({
        id: randomUUID(),
        date: new Date().toISOString(),
        author: userId,
        documentId: op.documentId,
        body: op.body,
        owner: op.owner,
        due: op.due,
        done: false,
      });
    } else {
      const item = cfg.comments.find((x) => x.id === op.id);
      if (!item) throw Error("Action introuvable");
      item.done = !item.done;
    }
    cfg.revision++;
    await tx.dataroom.update({ where: { id, societyId }, data: { workspace: cfg } });
    return cfg;
  });
  await createAuditLog({
    societyId,
    userId,
    action: "UPDATE",
    entity: "Dataroom",
    entityId: id,
    details: { event: op.kind, revision: result.revision },
  });
  revalidatePath("/dataroom/" + id);
  return result;
}

export async function participantReport(societyId: string, id: string) {
  await requireSocietyActionContext(societyId, policy);
  if ((await dataroomTier(societyId)) === "PRO") throw Error("Business requis");
  const room = await prisma.dataroom.findFirstOrThrow({
    where: { id, societyId },
    include: {
      documents: {
        where: { document: { societyId, deletedAt: null } },
        include: { document: { select: visionSelect } },
      },
      invitations: {
        orderBy: { createdAt: "desc" },
        take: 501,
        include: {
          personal: {
            where: { dataroomId: id },
            select: { documentId: true, seconds: true, lastActive: true },
          },
          _count: { select: { events: true } },
        },
      },
    },
  });
  const groups = externalGroups(room);
  const events = await prisma.dataroomEvent.groupBy({
    by: ["invitationId", "documentId", "kind"],
    where: {
      invitation: { dataroomId: id },
      invitationId: { in: room.invitations.slice(0, 500).map((i) => i.id) },
    },
    _count: { _all: true },
    _max: { createdAt: true },
  });
  const byInvite = Map.groupBy(events, (e) => e.invitationId);
  return {
    truncated: room.invitations.length > 500,
    rows: room.invitations.slice(0, 500).map((i) => {
      const group = groups.find((g) => g.id === i.groupId);
      const available = visiblePieces(room, group, i);
      const ids = new Map(available.map((a) => [a.document.id, a.document.fileName]));
      const history = (byInvite.get(i.id) ?? []).filter((e) => ids.has(e.documentId));
      const seen = new Set(history.map((e) => e.documentId));
      const requests = history.filter(
        (e) => e.kind === "download" || e.kind === "view" || e.kind.startsWith("page:"),
      );
      const contributions = history.filter((e) => e.kind === "upload");
      const personal = i.personal.filter((x) => ids.has(x.documentId));
      return {
        id: i.id,
        email: i.email,
        group: group?.name ?? "Retiré",
        active:
          !!group &&
          room.status === "ACTIF" &&
          !!room.expiresAt &&
          room.expiresAt > new Date() &&
          !i.revokedAt &&
          i.expiresAt > new Date(),
        viewed: new Set(requests.map((e) => e.documentId)).size,
        downloads: requests.filter((e) => e.kind === "download").reduce((n, e) => n + e._count._all, 0),
        contributions: contributions.reduce((n, e) => n + e._count._all, 0),
        lastRequest: history.reduce<Date | null>(
          (last, e) => (e._max.createdAt && (!last || e._max.createdAt > last) ? e._max.createdAt : last),
          null,
        ),
        reminders: i.reminders,
        delivery: i.delivery,
        reminderCount: i.reminderCount,
        opened: i.openedAt,
        seconds: personal.reduce((s, x) => s + x.seconds, 0),
        total: ids.size,
        seen: seen.size,
        actions: i._count.events,
        history: history.map((e) => ({
          file: ids.get(e.documentId)!,
          kind: e.kind.startsWith("page:")
            ? "Page " + e.kind.slice(5)
            : e.kind === "download"
              ? "Téléchargement"
              : e.kind === "view"
                ? "Ouverture"
                : e.kind,
          count: e._count._all,
          date: e._max.createdAt,
        })),
        unseen: available.filter((a) => !seen.has(a.document.id)).map((a) => a.document.fileName),
      };
    }),
  };
}
