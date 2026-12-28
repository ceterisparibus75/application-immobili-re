import { NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { watchedAssignments, workQueueCounts } from "@/lib/work-queue";

/**
 * Compteur d'items ouverts de la file « À traiter » (badge du header).
 * Même garde que la route /api/notifications : tout membre authentifié de la
 * société active (dashboard:read). Le compteur utilise la MÊME fonction de
 * calcul que la page /a-traiter (fetchWorkItems) — pas de seconde règle.
 */
export async function GET(request: Request) {
  const context = await requireActiveSocietyRouteContext({
    access: { module: "dashboard", permission: "read" },
  });
  if (context instanceof NextResponse) return context;

  const { societyId, userId } = context;
  // Le contrôle périodique ne parcourt pas les sources si rien n’est affecté.
  if (new URL(request.url).searchParams.has("veille")) {
    return NextResponse.json({ societyId, assigned: await watchedAssignments(societyId, userId) });
  }
  return NextResponse.json({ ...await workQueueCounts(societyId, userId), societyId });
}
