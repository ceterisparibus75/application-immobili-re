import { NextResponse } from "next/server";
import { verifyCronSecret } from "@/lib/cron-auth";
import { processDueWebhookDeliveries, purgeOldWebhookDeliveries } from "@/lib/webhooks/delivery";
import { reportError } from "@/lib/non-blocking-log";

export const maxDuration = 300;

/**
 * Tâche planifiée (toutes les 5 minutes) : nouveaux essais des livraisons de
 * webhooks dues (au plus 50 par passage, 6 essais par livraison) et purge du
 * journal des livraisons terminées depuis plus de 30 jours.
 */
export async function GET(request: Request) {
  if (!verifyCronSecret(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  try {
    const summary = await processDueWebhookDeliveries({ limit: 50 });
    const purged = await purgeOldWebhookDeliveries();
    return NextResponse.json({ ok: true, ...summary, purged });
  } catch (error) {
    reportError("cron.webhook-deliveries", error);
    return NextResponse.json({ ok: false, error: "Échec de l'envoi des webhooks" }, { status: 500 });
  }
}
