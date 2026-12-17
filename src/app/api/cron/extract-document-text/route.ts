/**
 * Tâche de nuit — extraction du texte des dernières versions PDF déposées sans
 * texte (décision « Extraire l'existant » du 17/12/2026). Lots bornés (25
 * documents, 240 s), aucune lecture IA ni quota : `src/lib/document-text-backfill.ts`.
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
    if (report.total === 0) {
      return NextResponse.json({ success: true, total: 0, message: "Aucun document à extraire" });
    }
    // Stockage indisponible : compté comme un échec (le passage n'a pas pu travailler).
    const failed = report.failed + (report.stoppedReason === "storage-unavailable" ? 1 : 0);
    return cronJsonResponse({ ...report }, { succeeded: report.extracted + report.empty, failed });
  } catch (error) {
    console.error("[cron/extract-document-text]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
