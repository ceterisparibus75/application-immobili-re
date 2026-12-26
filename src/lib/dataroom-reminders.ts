import { readWorkspace } from "./dataroom-workspace";
import { followUpDue } from "./dataroom-commercial";
import { hasDataroomTier } from "./dataroom-entitlements";
import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/email";
import { consumeEmailQuota } from "@/lib/email-quota";
import { escapeHtml } from "@/lib/escape-html";
import { env } from "@/lib/env";
import { dueReminder, externalGroups, invitationActive } from "./dataroom-policy";

export async function deliverInvitation(
  id: string,
  reminder = false,
  followUp?: { openedAt: Date; updatedAt: Date; inactiveSince: Date; previousCount: number },
) {
  const invite = await prisma.dataroomInvitation.findUnique({
    where: { id },
    include: { room: { include: { society: { select: { isDemo: true, isActive: true } } } } },
  });
  if (!invite || !invitationActive(invite)) return false;
  const room = invite.room;
  if (
    !room.society.isActive ||
    room.society.isDemo ||
    room.status !== "ACTIF" ||
    !room.password ||
    !room.expiresAt ||
    room.expiresAt <= new Date() ||
    !externalGroups(room).some((g) => g.id === invite.groupId) ||
    !env.AUTH_URL
  )
    return false;
  let note = "";
  if (followUp) {
    const item = readWorkspace(room.workspace).followUps.find((f) => f.id === id);
    if (
      !item ||
      invite.delivery !== "PENDING" ||
      invite.reminderCount !== 3 ||
      !invite.openedAt ||
      +invite.openedAt !== +followUp.openedAt ||
      +room.updatedAt !== +followUp.updatedAt ||
      (await prisma.dataroomBid.findFirst({ where: { invitationId: id }, select: { id: true } }))
    )
      return false;
    if (
      await prisma.dataroomEvent.findFirst({
        where: { invitationId: id, createdAt: { gt: followUp.inactiveSince } },
        select: { id: true },
      })
    ) {
      // Aucun envoi tenté. Libérer uniquement cette réservation pour le prochain délai.
      await prisma.dataroomInvitation.updateMany({
        where: { id, revokedAt: null, delivery: "PENDING", reminderCount: 3, openedAt: invite.openedAt },
        data: { delivery: "SENT", reminderCount: followUp.previousCount },
      });
      return true;
    }
    note = "<p>" + escapeHtml(item.message).replace(/\r?\n/g, "<br>") + "</p>";
  }
  const url = new URL("/dataroom/share/i-" + id, env.AUTH_URL);
  const sent =
    !(await consumeEmailQuota(room.societyId)) &&
    (
      await sendMail(
        invite.email,
        reminder ? "Rappel · Votre dataroom MyGestia" : "Invitation à une dataroom MyGestia",
        `<p>Vous êtes invité à consulter <strong>${escapeHtml(room.name)}</strong>.</p>${note}<p><a href="${escapeHtml(url.href)}">Ouvrir mon espace</a></p><p>Utilisez le mot de passe communiqué séparément et le code envoyé à cette adresse. Accès jusqu’au ${invite.expiresAt.toLocaleDateString("fr-FR")}.</p>`,
        undefined,
        undefined,
        undefined,
        undefined,
        room.societyId,
      )
    ).success;
  await prisma.dataroomInvitation.updateMany({
    where: { id, revokedAt: null },
    data: { delivery: sent ? "SENT" : "FAILED" },
  });
  return sent;
}

export async function sendInvitationReminders(now: Date) {
  let after = "";
  let failed = 0;
  for (;;) {
    const rows = await prisma.dataroomInvitation.findMany({
      where: {
        id: { gt: after },
        reminders: true,
        delivery: "SENT",
        openedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
        createdAt: { lte: new Date(+now - 2 * 86400000) },
        reminderCount: { lt: 2 },
        room: { status: "ACTIF", expiresAt: { gt: now }, society: { isDemo: false, isActive: true } },
      },
      orderBy: { id: "asc" },
      take: 50,
    });
    for (const row of rows) {
      const stage = dueReminder(row, now);
      if (!stage) continue;
      // Réserver avant envoi pour ne jamais rejouer un courriel d'issue incertaine.
      const claimed = await prisma.dataroomInvitation.updateMany({
        where: {
          id: row.id,
          reminderCount: row.reminderCount,
          openedAt: null,
          revokedAt: null,
          delivery: "SENT",
        },
        data: { reminderCount: stage, delivery: "PENDING" },
      });
      if (claimed.count && !(await deliverInvitation(row.id, true).catch(() => false))) failed++;
    }
    if (rows.length < 50) break;
    after = rows[rows.length - 1].id;
  }
  return failed + (await sendInactiveReminders(now));
}

// Le réglage est explicite par invitation, distinct des rappels avant première ouverture.
// Une réservation non confirmée est conservée pour contrôle humain, sans renvoi aveugle.
export async function sendInactiveReminders(now: Date) {
  let failed = 0;
  let after = "";
  for (;;) {
    const rooms = await prisma.dataroom.findMany({
      where: {
        id: { gt: after },
        status: "ACTIF",
        expiresAt: { gt: now },
        password: { not: null },
        society: { isDemo: false, isActive: true },
        workspace: { path: ["followUps"], not: [] },
      },
      orderBy: { id: "asc" },
      take: 20,
      select: {
        id: true,
        societyId: true,
        workspace: true,
        updatedAt: true,
        groups: true,
        templateKey: true,
      },
    });
    for (const room of rooms) {
      let rules;
      try {
        rules = readWorkspace(room.workspace).followUps;
      } catch {
        failed++;
        continue;
      }
      if (!rules.length || !(await hasDataroomTier(room.societyId, "BUSINESS"))) continue;
      const allowed = externalGroups(room).map((g) => g.id);
      const where = {
        dataroomId: room.id,
        groupId: { in: allowed },
        revokedAt: null,
        expiresAt: { gt: now },
        delivery: "SENT",
        bids: { none: {} },
        room: { updatedAt: room.updatedAt, status: "ACTIF", expiresAt: { gt: now } },
      };
      const invites = await prisma.dataroomInvitation.findMany({
        where: {
          ...where,
          id: { in: rules.map((r) => r.id) },
          openedAt: { not: null },
          reminderCount: { lt: 3 },
        },
      });
      for (const row of invites) {
        const rule = rules.find((r) => r.id === row.id);
        if (!rule || !row.openedAt || !followUpDue(row, rule.days, now)) continue;
        const inactiveSince = new Date(+now - rule.days * 86400000);
        const claimed = await prisma.dataroomInvitation.updateMany({
          where: {
            ...where,
            id: row.id,
            openedAt: row.openedAt,
            reminderCount: row.reminderCount,
            events: { none: { createdAt: { gt: inactiveSince } } },
          },
          data: { reminderCount: 3, delivery: "PENDING" },
        });
        if (
          claimed.count &&
          !(await deliverInvitation(row.id, true, {
            openedAt: row.openedAt,
            inactiveSince,
            previousCount: row.reminderCount,
            updatedAt: room.updatedAt,
          }).catch(() => false))
        )
          failed++;
      }
    }
    if (rooms.length < 20) return failed;
    after = rooms[rooms.length - 1].id;
  }
}
