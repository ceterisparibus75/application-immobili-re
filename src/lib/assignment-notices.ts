import type { Prisma } from "@/generated/prisma/client";
import { filterRecipientsByPreference } from "@/lib/notification-preferences-server";

type Assignment = { id: string; userId: string; societyId: string };
const type = "WORK_ITEM_ASSIGNED";
const noticeId = (id: string) => "assignment_" + id;

// Same transaction as the assignment. No source key, title or client data in the inbox.
export async function notifyAssignment(tx: Prisma.TransactionClient, assignment: Assignment) {
  const { id, userId, societyId } = assignment;
  if (!(await filterRecipientsByPreference([userId], type, "inApp", tx)).length) return;
  await tx.notification.create({
    data: {
      id: noticeId(id), userId, societyId, type,
      title: "Nouvelle tâche assignée",
      message: "Consultez vos tâches assignées dans À traiter.",
      link: "/a-traiter?volet=assignees&affectation=" + encodeURIComponent(id),
    },
  });
}

export async function closeAssignmentNotice(tx: Prisma.TransactionClient, assignment: Assignment, message: string) {
  const { id, userId, societyId } = assignment;
  const where = { id: noticeId(id), userId, societyId, type } as const;
  await tx.notification.updateMany({
    where: { ...where, isRead: false }, data: { isRead: true, readAt: new Date() },
  });
  await tx.notification.updateMany({
    where, data: { title: "Affectation passée", message, link: null },
  });
}
