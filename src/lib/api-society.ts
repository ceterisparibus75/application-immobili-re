import { UserRole } from "@/generated/prisma/client";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getFullSession } from "@/lib/auth-session";
import { ForbiddenError, requireSocietyAccess, type SocietyPolicy } from "@/lib/permissions";

export type ActiveSocietyRouteContext = {
  societyId: string;
  userId: string;
};

type RequireActiveSocietyOptions = {
  minRole?: UserRole;
  access: Omit<SocietyPolicy, "minRole">;
  societyId?: string | null;
  alsoRead?: readonly SocietyPolicy["module"][];
};

/**
 * Standardise l'accès aux routes liées à la société active afin d'éviter
 * les oublis de vérification d'appartenance/permissions.
 */
export async function requireActiveSocietyRouteContext(
  options: RequireActiveSocietyOptions
): Promise<ActiveSocietyRouteContext | NextResponse> {
  // Session à moitié ouverte (2FA en attente) = non authentifiée.
  const session = await getFullSession();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  }

  if (!options?.access) return NextResponse.json({ error: "Accès refusé" }, { status: 403 });

  const cookieStore = await cookies();
  const societyId =
    options.societyId ?? cookieStore.get("active-society-id")?.value ?? null;

  if (!societyId) {
    return NextResponse.json(
      { error: "Société non sélectionnée" },
      { status: 400 }
    );
  }

  try {
    await requireSocietyAccess(session.user.id, societyId, { ...options.access, minRole: options.minRole });
    for (const moduleName of options.alsoRead ?? []) {
      await requireSocietyAccess(session.user.id, societyId, { module: moduleName, permission: "read" });
    }
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    throw error;
  }

  return {
    societyId,
    userId: session.user.id,
  };
}
