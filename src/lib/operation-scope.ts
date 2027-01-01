import { cookies } from "next/headers";
import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { ACTIVE_SOCIETY_COOKIE } from "@/lib/active-society-cookie";
import { prisma } from "@/lib/prisma";

// Supervision est globale. Le registre exige le rôle dans la société active.
export async function operationScope() {
  const { userId } = await requireAuthenticatedActionContext();
  const societyId = (await cookies()).get(ACTIVE_SOCIETY_COOKIE)?.value;
  if (!societyId) return null;
  const member = await prisma.userSociety.findFirst({
    where: { userId, societyId, role: "SUPER_ADMIN", user: { isActive: true }, society: { isActive: true } },
    select: { society: { select: { name: true } } },
  });
  if (!member) return null;
  // Pas de reprise implicite des anciennes entrées globales v1.
  const prefix = "ops-log:v2:" + Buffer.from(societyId).toString("hex") + ":";
  return { userId, societyId, prefix, name: member.society.name };
}
