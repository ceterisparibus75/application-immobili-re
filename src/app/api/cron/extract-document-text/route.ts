/**
 * Tâche de nuit — extraction du texte des dernières versions PDF restées sans
 * texte (décisions du 17/12/2026). Lots de 25 enchaînés, aucun document commencé
 * après 180 s, téléchargements limités à 60 s, analyse isolée (worker, 30 s,
 * 512 Mo, 60 premières pages), fichiers de plus de 50 Mo écartés, aucune lecture
 * IA ni quota : `src/lib/document-text-backfill.ts`.
 *
 * Réponse (`cronJsonResponse`) : 200 si aucun échec ; 207 si des échecs suivent
 * des réussites ; 500 si aucune réussite et au moins un échec. Échecs : les
 * téléchargements passagers, les refus du stockage écartés pour le passage, plus
 * un pour tout arrêt anticipé autre que la limite de temps (stockage indisponible
 * ou mal configuré, analyse impossible). Fichiers absents, illisibles, scannés et
 * trop gros sont traités : ils comptent comme réussites, jamais comme échecs.
 * Authentification : Bearer {CRON_SECRET}
 */
import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { runTextBackfill } from "@/lib/document-text-backfill";

export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!env.CRON_SECRET) {
    return NextResponse.json(
      { error: { code: "CRON_NOT_CONFIGURED", message: "CRON_SECRET non configuré" } },
      { status: 500 }
    );
  }
  if (!verifyCronSecret(req.headers.get("authorization"))) {
    return NextResponse.json({ error: { code: "UNAUTHORIZED", message: "Non autorisé" } }, { status: 401 });
  }

  try {
    const report = await runTextBackfill();
    const abnormalStop = report.stoppedReason !== null && report.stoppedReason !== "time-limit";
    if (report.total === 0 && !abnormalStop) {
      return NextResponse.json({ success: true, total: 0, message: "Aucun document à extraire" });
    }
    const failed = report.unavailable + report.refused + (abnormalStop ? 1 : 0);
    const succeeded = report.extracted + report.empty + report.missing + report.unreadable + report.tooLarge;
    return cronJsonResponse({ ...report }, { succeeded, failed });
  } catch (error) {
    console.error("[cron/extract-document-text]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
