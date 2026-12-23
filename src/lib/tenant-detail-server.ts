import "server-only";
import { prisma } from "@/lib/prisma";
import { getOptionalSocietyActionContext } from "@/lib/action-society";

export async function loadTenantDetail(societyId: string, tenantId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "read" });
  if (!context) return null;

  return prisma.tenant.findFirst({
    where: { id: tenantId, societyId, deletedAt: null },
    include: {
      leases: {
        where: { societyId, deletedAt: null },
        include: {
          lot: {
            include: { building: { select: { id: true, name: true, city: true } } },
          },
        },
        orderBy: { startDate: "desc" },
      },
      guarantees: true,
      documentChecklist: true,
      secondaryContacts: { orderBy: { name: "asc" } },
      portalAccess: {
        select: {
          isActive: true,
          lastLoginAt: true,
          invitedAt: true,
        },
      },
      _count: { select: { leases: true, documents: true } },
    },
  });
}
