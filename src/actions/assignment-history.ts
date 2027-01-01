"use server";

import { headers } from "next/headers";
import { requirePageSocietyContext } from "@/lib/active-society";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";

export async function changeAssignmentRead(society: string, id: string, read: boolean) {
  const { userId, societyId } = await requirePageSocietyContext((await headers()).get("x-society-id"), {
    module: "dashboard", permission: "read",
  });
  if (society !== societyId || typeof id !== "string" || typeof read !== "boolean") return false;
  const { count } = await prisma.notification.updateMany({
    where: { userId, societyId, id, type: "WORK_ITEM_ASSIGNED", link: { not: null }, isRead: !read },
    data: { isRead: read, readAt: read ? new Date() : null },
  });
  revalidatePath("/notifications/affectations");
  return count === 1;
}
