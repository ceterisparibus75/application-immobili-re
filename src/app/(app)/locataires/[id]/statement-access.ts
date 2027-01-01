"use server";

import { cookies } from "next/headers";
import { ACTIVE_SOCIETY_COOKIE } from "@/lib/active-society-cookie";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { getFullSession } from "@/lib/auth-session";
import { getEffectivePermissions, requireSocietyAccess } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";

// Un appel séparé relit le cookie et la session après la préparation du fichier.
// Le contexte de la page ne confère jamais de droit.
export async function canReleaseStatement(
  societyId: string, tenantId: string, viewer: string, format: "csv" | "pdf",
): Promise<boolean> {
  if (!societyId || !tenantId || typeof tenantId !== "string" ||
      (format !== "csv" && format !== "pdf")) return false;
  if ((await cookies()).get(ACTIVE_SOCIETY_COOKIE)?.value !== societyId) return false;
  const context = await getOptionalSocietyActionContext(societyId, {
    module: "locataires", permission: "read",
    ...(format === "pdf" && { minRole: "COMPTABLE" as const }),
  });
  if (!context || context.societyId !== societyId) return false;
  const tenant = await prisma.tenant.findFirst({
    where: { id: tenantId, societyId, deletedAt: null }, select: { id: true },
  });
  if (!tenant) return false;
  const access = await getEffectivePermissions(context.userId, societyId);
  return !!access && access.permissions.locataires.includes("read") &&
    viewer === JSON.stringify([context.userId, access.role]);
}

// Appel distinct depuis la fiche. Une relecture dans canReleaseStatement
// conserverait les cookies reçus avant la lecture asynchrone du locataire.
export async function confirmStatementViewer(
  societyId: string, viewer: string, format: "csv" | "pdf",
): Promise<boolean> {
  if (!societyId || (format !== "csv" && format !== "pdf")) return false;
  if ((await cookies()).get(ACTIVE_SOCIETY_COOKIE)?.value !== societyId) return false;
  const session = await getFullSession();
  const userId = session?.user?.id;
  if (!userId) return false;
  const access = await requireSocietyAccess(userId, societyId, {
    module: "locataires", permission: "read",
    ...(format === "pdf" && { minRole: "COMPTABLE" as const }),
  }).catch(() => null);
  return !!access && viewer === JSON.stringify([userId, access.role]);
}
