/**
 * Cron job — Relance l'analyse IA pour les documents en erreur ou restés « pending »
 * plus de 30 minutes, 3 essais au plus
 * par document (compteur `aiRetryCount`, src/lib/document-ai-retry.ts).
 * À appeler périodiquement (ex: toutes les heures) via Vercel Cron ou un scheduler externe.
 * Authentification : Bearer {CRON_SECRET}
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { verifyCronSecret } from "@/lib/cron-auth";
import { aiTransportFailureUpdate } from "@/lib/document-ai-retry";
import { aiRetryCandidatesSql } from "@/lib/document-ai-retry-candidates";
import { cronJsonResponse } from "@/lib/cron-result";

export const maxDuration = 300; // 5 minutes max

/** Refus de la route d'analyse qui ne sont pas des échecs (`runDocumentAiReading`). */
// AI_DISABLED : IA désactivée pour la société (20/12/2026), le document reste sans lecture.
const SKIP_CODES = new Set<string | null>(["SUPERSEDED", "ALREADY_READ", "AI_DISABLED"]);

async function responseCode(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { code?: unknown };
    return typeof body.code === "string" ? body.code : null;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!env.CRON_SECRET) {
    return NextResponse.json(
      { error: { code: "CRON_NOT_CONFIGURED", message: "CRON_SECRET non configuré" } },
      { status: 500 }
    );
  }
  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "Non autorisé" } },
      { status: 401 }
    );
  }

  try {
    // Documents en erreur ou « pending » bloqués depuis 30 min (PDF ou image, non
    // supprimés) essayés moins de 3 fois,
    // les moins essayés d'abord ; 20 par passage. Chaque échec de la route
    // d'analyse incrémente le compteur : au 3e, la tâche abandonne le document.
    // Version remplacée par une plus récente : plus reprise (décision du 17/12/2026,
    // `src/lib/document-ai-retry-candidates.ts`).
    const failedDocs = await prisma.$queryRaw<Array<{ id: string }>>(aiRetryCandidatesSql());

    if (failedDocs.length === 0) {
      return NextResponse.json({ success: true, retried: 0, message: "Aucun document à retraiter" });
    }

    const appUrl = env.AUTH_URL ?? "http://localhost:3000";
    let retried = 0;
    let failed = 0;
    let skipped = 0;

    for (const doc of failedDocs) {
      const attemptStartedAt = new Date();
      let reachedRoute = false;
      try {
        const res = await fetch(`${appUrl}/api/documents/${doc.id}/analyze`, {
          method: "POST",
          headers: {
            "x-cron-secret": env.CRON_SECRET,
          },
        });

        if (res.ok) {
          reachedRoute = true;
          retried++;
        } else if ((res.status === 409 || res.status === 403) && SKIP_CODES.has(await responseCode(res))) {
          // Revue R17 (M3) : version remplacée ou document déjà lu entre la sélection
          // et l'appel — la route a répondu, rien à faire : ni échec ni essai compté.
          reachedRoute = true;
          skipped++;
        } else {
          failed++;
          console.error(`[cron/ai-retry] Doc ${doc.id} failed:`, res.status);
        }
      } catch (err) {
        failed++;
        console.error(`[cron/ai-retry] Doc ${doc.id} exception:`, err);
      }

      // A249 : si la route n'a enregistré aucune issue (transport, plateforme),
      // l'essai est compté ici pour que la file avance ; sans effet si la route
      // a daté un échec, un quota atteint (A66) ou un succès.
      if (!reachedRoute) {
        try {
          await prisma.document.updateMany(aiTransportFailureUpdate(doc.id, attemptStartedAt));
        } catch (err) {
          console.error(`[cron/ai-retry] Doc ${doc.id} essai non compté:`, err);
        }
      }

      // Petite pause pour ne pas surcharger l'API IA
      await new Promise((r) => setTimeout(r, 1000));
    }

    // A248 : tout en échec → HTTP 500, échec partiel → HTTP 207.
    return cronJsonResponse({ total: failedDocs.length, retried, failed, skipped }, { succeeded: retried, failed });
  } catch (error) {
    console.error("[cron/ai-retry]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
