import { NextRequest, NextResponse } from "next/server";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { syncInseeIndexSeries } from "@/lib/insee-sync";

/**
 * Route CRON : synchronise les indices IRL, ILC, ILAT et ICC depuis l'API BDM INSEE
 * (publique, sans authentification). Logique dans src/lib/insee-sync.ts.
 *
 * Planifiée tous les jours (vercel.json) : la date de parution réelle (`releasedAt`)
 * est ainsi constatée au plus tard le lendemain de la publication INSEE.
 *
 * `?full=1` : import de l'historique complet (import initial / rattrapage manuel).
 *
 * Protégée par le header Authorization: Bearer CRON_SECRET
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");

  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const full = new URL(req.url).searchParams.get("full") === "1";
  const sync = await syncInseeIndexSeries({ full });

  const results: Record<string, { synced: number; anomalies: number; error?: string }> = {};
  for (const [indexType, res] of Object.entries(sync.results)) {
    results[indexType] = {
      synced: res.created + res.updated,
      anomalies: res.anomalies.length,
      ...(res.error ? { error: res.error } : {}),
    };
  }

  if (sync.anomalyCount > 0) {
    console.error("[cron/sync-indices] anomalies INSEE non appliquées :", JSON.stringify(Object.values(sync.results).flatMap((r) => r.anomalies)));
  }

  // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts) ; un
  // indice synchronisé sans erreur = une opération réussie.
  return cronJsonResponse(
    {
      full,
      anomalyCount: sync.anomalyCount,
      anomalies: Object.values(sync.results).flatMap((r) => r.anomalies),
      errors: sync.errors,
      results,
    },
    {
      succeeded: Object.values(sync.results).filter((r) => !r.error).length,
      failed: sync.errors.length,
    }
  );
}
