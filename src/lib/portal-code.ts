import { prisma } from "@/lib/prisma";

/** Après comparaison du code, une seule requête peut consommer cette version. */
export async function consumePortalCode(
  tenant: { id: string; societyId: string },
  portal: { id: string; activationCode: string | null },
  purpose: "login" | "activate",
): Promise<boolean> {
  if (!tenant.societyId?.trim() || !tenant.id || !portal.id || !portal.activationCode) return false;
  const now = new Date();
  const result = await prisma.tenantPortalAccess.updateMany({
    where: {
      id: portal.id,
      tenantId: tenant.id,
      tenant: { societyId: tenant.societyId, isActive: true, deletedAt: null },
      activationCode: portal.activationCode,
      activationCodeExpiresAt: { gt: now },
      ...(purpose === "login" ? { isActive: true } : {}),
    },
    data: {
      ...(purpose === "activate" ? { isActive: true } : {}),
      activationCode: null,
      activationCodeExpiresAt: null,
      lastLoginAt: now,
    },
  });
  return result.count === 1;
}
