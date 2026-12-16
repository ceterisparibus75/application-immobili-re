import { NextRequest, NextResponse } from "next/server";
import { verifyCronSecret } from "@/lib/cron-auth";
import { cronJsonResponse } from "@/lib/cron-result";
import {
  buildDailyDigestForUser,
  getEligibleUserIdsForDigest,
  recordDigestIndexationSnapshots,
} from "@/lib/daily-digest";
import { releaseDailyDigest, reserveDailyDigest } from "@/lib/daily-digest-reservation";
import { deliverEmail } from "@/lib/email-delivery";
import { sendDailyDigestEmail } from "@/lib/email";

/**
 * Cron : envoie le digest quotidien à chaque utilisateur éligible.
 *
 * Planifié à 7h30 UTC (soit 8h30/9h30 Paris selon saison). Silencieux
 * quand rien à signaler : un utilisateur sans action à traiter ne reçoit
 * PAS d'email (calm inbox).
 *
 * Un seul récapitulatif par jour civil de Paris (A192, 16/12/2026) : les
 * utilisateurs déjà servis sont hors sélection, et l'envoi est réservé par une
 * mise à jour conditionnelle de `dailyDigestLastSentAt` AVANT le courriel
 * (seule l'exécution qui obtient la réservation envoie). Envoi refusé → l'ancienne
 * date est remise, une reprise le même jour reste possible.
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!verifyCronSecret(authHeader)) {
    return NextResponse.json({ error: "Non autorise" }, { status: 401 });
  }

  try {
    const now = new Date();
    const userIds = await getEligibleUserIdsForDigest(now);
    let sent = 0;
    let skipped = 0;
    let alreadySent = 0;
    const errors: string[] = [];

    for (const userId of userIds) {
      try {
        const digest = await buildDailyDigestForUser(userId, now);
        if (!digest) {
          skipped++;
          continue;
        }
        if (digest.totals.grandTotal === 0) {
          // Rien à signaler = pas d'email (les motifs résolus sortent de l'instantané)
          await recordDigestIndexationSnapshots(digest);
          skipped++;
          continue;
        }
        if (!(await reserveDailyDigest(userId, now))) {
          // Une autre exécution a déjà envoyé (ou envoie) le récapitulatif du jour.
          alreadySent++;
          continue;
        }
        const result = await deliverEmail(
          "cron/daily-digest",
          () =>
            sendDailyDigestEmail({
              to: digest.userEmail,
              recipientName: digest.userName,
              societies: digest.societies,
              totals: digest.totals,
              date: now,
            }),
          { userId },
        );
        if (result.ok) {
          sent++;
          // Les motifs d'indexation signalés ne seront pas renvoyés demain.
          await recordDigestIndexationSnapshots(digest);
        } else {
          await releaseDailyDigest(userId, now, digest.previousSentAt ?? null);
          errors.push(`User ${userId}: ${result.error}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`User ${userId}: ${msg}`);
      }
    }

    if (errors.length > 0) {
      console.error("[cron/daily-digest]", `${sent} envoyes, ${skipped} ignores, ${errors.length} erreurs`, errors);
    }
    // A248 : règle commune des tâches planifiées (src/lib/cron-result.ts).
    return cronJsonResponse({ sent, skipped, alreadySent, errors: errors.length }, { succeeded: sent, failed: errors.length });
  } catch (error) {
    console.error("[cron/daily-digest]", error);
    return NextResponse.json({ error: "Erreur lors du digest quotidien" }, { status: 500 });
  }
}
