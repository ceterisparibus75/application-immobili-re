/**
 * Tâche de nuit — extraction du texte des dernières versions PDF restées sans
 * texte (décisions du 17/12/2026). Lots de 25 enchaînés jusqu'à 240 s,
 * téléchargements limités à 30 s, aucune lecture IA ni quota :
 * `src/lib/document-text-backfill.ts`.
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
    if (report.total === 0 && report.stoppedReason !== "storage-unavailable") {
      return NextResponse.json({ success: true, total: 0, message: "Aucun document à extraire" });
    }
    // Stockage indisponible : compté comme un échec de plus (passage interrompu).
    const failed = report.unreadable + report.missing + report.unavailable
      + (report.stoppedReason === "storage-unavailable" ? 1 : 0);
    return cronJsonResponse({ ...report }, { succeeded: report.extracted + report.empty, failed });
  } catch (error) {
    console.error("[cron/extract-document-text]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
