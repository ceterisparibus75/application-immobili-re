import { NextRequest, NextResponse } from "next/server";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import { buildDailyDigestForUser, recordDigestIndexationSnapshots } from "@/lib/daily-digest";
import { deliverEmail } from "@/lib/email-delivery";
import { sendDailyDigestEmail } from "@/lib/email";
import {
  WEEKLY_DIGEST_PROOF_ENTITY,
  getEligibleUserIdsForWeeklyDigest,
  parisIsoWeekKey,
  releaseWeeklyDigest,
  reserveWeeklyDigest,
  weeklyDigestAlreadyProven,
  weeklyDigestProofEntityId,
} from "@/lib/weekly-digest";

/**
 * Cron : résumé hebdomadaire (décision du 16/12/2026, audit A497), le lundi à 7 h 30 UTC.
 * Même contenu que le résumé quotidien, silencieux s'il n'y a rien à signaler.
 *
 * Un seul envoi par utilisateur et par semaine ISO de Paris (`src/lib/weekly-digest.ts`) :
 * preuve d'envoi déjà acceptée → semaine marquée sans renvoi ; sinon réservation conditionnelle
 * AVANT l'envoi (deux passages simultanés : un seul envoie) ; envoi refusé → réservation rendue.
 */
export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Non autorise" }, { status: 401 });
  }

  try {
    const now = new Date();
    const weekKey = parisIsoWeekKey(now);
    const userIds = await getEligibleUserIdsForWeeklyDigest(weekKey);
    let sent = 0;
    let skipped = 0;
    let alreadySent = 0;
    const errors: string[] = [];

    for (const userId of userIds) {
      try {
        if (await weeklyDigestAlreadyProven(userId, weekKey)) {
          // Envoi accepté lors d'un passage précédent : la semaine est seulement marquée.
          await reserveWeeklyDigest(userId, weekKey, now);
          alreadySent++;
          continue;
        }
        const digest = await buildDailyDigestForUser(userId, now, { frequency: "weekly" });
        if (!digest) {
          skipped++;
          continue;
        }
        if (digest.totals.grandTotal === 0) {
          await recordDigestIndexationSnapshots(digest);
          skipped++;
          continue;
        }
        if (!(await reserveWeeklyDigest(userId, weekKey, now))) {
          alreadySent++;
          continue;
        }
        const result = await deliverEmail(
          "cron/weekly-digest",
          () =>
            sendDailyDigestEmail({
              to: digest.userEmail,
              recipientName: digest.userName,
              societies: digest.societies,
              totals: digest.totals,
              date: now,
              frequency: "weekly",
              proofContext: {
                entityType: WEEKLY_DIGEST_PROOF_ENTITY,
                entityId: weeklyDigestProofEntityId(userId, weekKey),
                sentById: null,
                recipientName: digest.userName,
              },
            }),
          { userId },
        );
        if (result.ok) {
          sent++;
          await recordDigestIndexationSnapshots(digest);
        } else {
          await releaseWeeklyDigest(userId, weekKey, now, {
            week: digest.previousWeek ?? null,
            sentAt: digest.previousSentAt ?? null,
          });
          errors.push(`User ${userId}: ${result.error}`);
        }
      } catch (err) {
        errors.push(`User ${userId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (errors.length > 0) {
      console.error("[cron/weekly-digest]", `${sent} envoyes, ${skipped} ignores, ${errors.length} erreurs`, errors);
    }
    return cronJsonResponse(
      { week: weekKey, sent, skipped, alreadySent, errors: errors.length },
      { succeeded: sent, failed: errors.length },
    );
  } catch (error) {
    console.error("[cron/weekly-digest]", error);
    return NextResponse.json({ error: "Erreur lors du résumé hebdomadaire" }, { status: 500 });
  }
}
