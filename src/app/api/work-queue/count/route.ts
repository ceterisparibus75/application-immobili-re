import { NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { assignmentVersion } from "@/lib/assignment-version";
import { watchedAssignmentKeys, workQueueSnapshot } from "@/lib/work-queue";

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
  const { count, keys } = new URL(request.url).searchParams.has("veille")
    ? { count: undefined, keys: await watchedAssignmentKeys(societyId, userId) }
    : await workQueueSnapshot(societyId, userId);
  return NextResponse.json({ societyId, count, assigned: keys.length }, {
    headers: {
      "Cache-Control": "private, no-store",
      "X-Assignment-Version": assignmentVersion(societyId, userId, keys),
    },
  });
}
