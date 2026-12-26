import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/email";
import { consumeEmailQuota } from "@/lib/email-quota";
import { escapeHtml } from "@/lib/escape-html";
import { env } from "@/lib/env";
import { dueReminder, externalGroups, invitationActive } from "./dataroom-policy";

export async function deliverInvitation(id: string, reminder = false) {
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
  const url = new URL("/dataroom/share/i-" + id, env.AUTH_URL);
  const sent =
    !(await consumeEmailQuota(room.societyId)) &&
    (
      await sendMail(
        invite.email,
        reminder ? "Rappel · Votre dataroom MyGestia" : "Invitation à une dataroom MyGestia",
        `<p>Vous êtes invité à consulter <strong>${escapeHtml(room.name)}</strong>.</p><p><a href="${escapeHtml(url.href)}">Ouvrir mon espace</a></p><p>Utilisez le mot de passe communiqué séparément et le code envoyé à cette adresse. Accès jusqu’au ${invite.expiresAt.toLocaleDateString("fr-FR")}.</p>`,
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
        where: { id: row.id, reminderCount: row.reminderCount, openedAt: null, revokedAt: null, delivery: "SENT" },
        data: { reminderCount: stage, delivery: "PENDING" },
      });
      if (claimed.count && !(await deliverInvitation(row.id, true).catch(() => false))) failed++;
    }
    if (rows.length < 50) break;
    after = rows[rows.length - 1].id;
  }
  return failed;
}
