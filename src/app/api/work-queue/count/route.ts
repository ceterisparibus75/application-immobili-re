import { NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { countOpenWorkItems } from "@/lib/work-queue";

/**
 * Compteur d'items ouverts de la file « À traiter » (badge du header).
 * Même garde que la route /api/notifications : tout membre authentifié de la
 * société active (dashboard:read). Le compteur utilise la MÊME fonction de
 * calcul que la page /a-traiter (fetchWorkItems) — pas de seconde règle.
 */
export async function GET() {
  const context = await requireActiveSocietyRouteContext({
    access: { module: "dashboard", permission: "read" },
  });
  if (context instanceof NextResponse) return context;

  const count = await countOpenWorkItems(context.societyId, context.userId);
  return NextResponse.json({ count, societyId: context.societyId });
}
