import { createHmac, randomUUID } from "crypto";
import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { request as httpsRequest } from "https";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encryption";
import { reportError } from "@/lib/non-blocking-log";
import { runAfterResponse } from "@/lib/after-response";
import type { Prisma } from "@/generated/prisma/client";
import { checkWebhookUrlSyntax, createSafeLookup } from "./url-safety";
import type { WebhookEvent } from "./events";

/**
 * Envoi des webhooks : une ligne `WebhookDelivery` par événement et par
 * webhook abonné, tentée aussitôt après la réponse (`after()`), puis relancée
 * par la tâche `/api/cron/webhook-deliveries` (toutes les 5 minutes) avec un
 * recul croissant. Au plus `MAX_ATTEMPTS` essais, puis statut FAILED.
 *
 * Requête : POST JSON, en-têtes
 * - `X-MyGestia-Event` : type d'événement ;
 * - `X-MyGestia-Delivery` : identifiant de la livraison (idempotence côté client) ;
 * - `X-MyGestia-Signature` : `t=<horodatage unix>,v1=<HMAC-SHA256 hexadécimal>`
 *   calculé avec le secret du webhook sur `"<t>.<corps brut>"`.
 * Réponse 2xx = livrée. Redirections non suivies (échec). Délai : 10 s.
 */
export const MAX_ATTEMPTS = 6;
/** Délai avant le prochain essai, selon le nombre d'essais déjà faits (1 à 5). */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 12 * 3_600_000];
const REQUEST_TIMEOUT_MS = 10_000;
/** Durée pendant laquelle une livraison prise en charge n'est pas reprise par un autre processus. */
const CLAIM_LEASE_MS = 2 * 60_000;
/** Conservation du journal des livraisons terminées. */
export const DELIVERY_RETENTION_DAYS = 30;

export function nextRetryDelayMs(attemptsDone: number): number {
  return RETRY_DELAYS_MS[Math.min(Math.max(attemptsDone, 1), RETRY_DELAYS_MS.length) - 1];
}

export function signWebhookPayload(secret: string, timestamp: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
}

export type PostResult = { status: number };
export type WebhookPoster = (url: string, body: string, headers: Record<string, string>) => Promise<PostResult>;

/** POST HTTPS avec résolution DNS contrôlée à la connexion (anti-SSRF, anti-rebinding). */
export const postWebhook: WebhookPoster = (url, body, headers) =>
  new Promise((resolve, reject) => {
    const syntax = checkWebhookUrlSyntax(url);
    if (!syntax.ok) {
      reject(new Error(syntax.reason));
      return;
    }
    const req = httpsRequest(
      syntax.url,
      {
        method: "POST",
        headers: { ...headers, "Content-Length": Buffer.byteLength(body).toString() },
        lookup: createSafeLookup() as never,
        timeout: REQUEST_TIMEOUT_MS,
      },
      (res) => {
        // Le corps de la réponse n'est pas lu au-delà du nécessaire.
        res.resume();
        resolve({ status: res.statusCode ?? 0 });
      }
    );
    req.on("timeout", () => req.destroy(new Error("Délai de réponse dépassé (10 s)")));
    req.on("error", reject);
    req.end(body);
  });

function truncate(text: string, max = 500): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Tente une livraison. Prise en charge atomique (une seule instance l'envoie
 * même si la tâche planifiée et l'envoi immédiat se croisent).
 */
export async function deliverWebhook(deliveryId: string, poster: WebhookPoster = postWebhook): Promise<"succeeded" | "retry" | "failed" | "skipped"> {
  const now = new Date();
  const claimed = await prisma.webhookDelivery.updateMany({
    where: {
      id: deliveryId,
      status: "PENDING",
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
    },
    data: { nextAttemptAt: new Date(now.getTime() + CLAIM_LEASE_MS), lastAttemptAt: now },
  });
  if (claimed.count === 0) return "skipped";

  const delivery = await prisma.webhookDelivery.findUnique({
    where: { id: deliveryId },
    select: {
      id: true,
      event: true,
      payload: true,
      attempts: true,
      societyId: true,
      webhook: { select: { id: true, societyId: true, url: true, isActive: true, secretEncrypted: true } },
    },
  });
  if (!delivery) return "skipped";

  // Le webhook doit appartenir à la même société que la livraison (défense en profondeur).
  if (!delivery.webhook.isActive || delivery.webhook.societyId !== delivery.societyId) {
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: { status: "FAILED", nextAttemptAt: null, lastError: "Webhook désactivé : livraison abandonnée." },
    });
    return "failed";
  }

  const attempts = delivery.attempts + 1;
  let status: number | null = null;
  let error: string | null = null;
  try {
    const secret = decrypt(delivery.webhook.secretEncrypted);
    const body = JSON.stringify(delivery.payload);
    const timestamp = Math.floor(Date.now() / 1000);
    const result = await poster(delivery.webhook.url, body, {
      "Content-Type": "application/json",
      "User-Agent": "MyGestia-Webhooks/1.0",
      "X-MyGestia-Event": delivery.event,
      "X-MyGestia-Delivery": delivery.id,
      "X-MyGestia-Signature": `t=${timestamp},v1=${signWebhookPayload(secret, timestamp, body)}`,
    });
    status = result.status;
    if (status < 200 || status >= 300) error = `Réponse HTTP ${status}`;
  } catch (err) {
    error = truncate(err instanceof Error ? err.message : String(err));
  }

  if (!error) {
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: { status: "SUCCEEDED", attempts, responseStatus: status, deliveredAt: new Date(), nextAttemptAt: null, lastError: null },
    });
    return "succeeded";
  }

  const exhausted = attempts >= MAX_ATTEMPTS;
  await prisma.webhookDelivery.update({
    where: { id: delivery.id },
    data: {
      status: exhausted ? "FAILED" : "PENDING",
      attempts,
      responseStatus: status,
      lastError: error,
      nextAttemptAt: exhausted ? null : new Date(Date.now() + nextRetryDelayMs(attempts)),
    },
  });
  return exhausted ? "failed" : "retry";
}

/** Livraisons dues (tâche planifiée). */
export async function processDueWebhookDeliveries(options: { limit?: number; poster?: WebhookPoster } = {}) {
  const now = new Date();
  const due = await prisma.webhookDelivery.findMany({
    // Société de démonstration exclue des tâches planifiées (A264) : aucun appel sortant.
    where: { status: "PENDING", society: NOT_DEMO_SOCIETY, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: options.limit ?? 50,
  });
  const summary = { processed: 0, succeeded: 0, retry: 0, failed: 0, skipped: 0 };
  for (const { id } of due) {
    try {
      const outcome = await deliverWebhook(id, options.poster);
      summary.processed++;
      summary[outcome]++;
    } catch (error) {
      reportError("webhooks.deliver", error, { deliveryId: id });
    }
  }
  return summary;
}

/** Purge du journal : livraisons terminées de plus de 30 jours. */
export async function purgeOldWebhookDeliveries(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - DELIVERY_RETENTION_DAYS * 86_400_000);
  const result = await prisma.webhookDelivery.deleteMany({
    where: { status: { in: ["SUCCEEDED", "FAILED"] }, createdAt: { lt: before } },
  });
  return result.count;
}

/**
 * Émet un événement pour une société : une livraison par webhook actif abonné,
 * tentée après la réponse. `buildData` produit la ressource (sérialiseur de
 * l'API publique), appelé seulement si un webhook est abonné. Ne lève jamais d'exception (l'action métier qui
 * l'appelle ne doit pas échouer à cause d'un webhook).
 */
export async function emitWebhookEvent(
  societyId: string,
  event: WebhookEvent,
  buildData: () => Record<string, unknown> | Promise<Record<string, unknown>>
): Promise<void> {
  try {
    const webhooks = await prisma.webhook.findMany({
      where: { societyId, isActive: true, events: { has: event } },
      select: { id: true },
    });
    if (!webhooks?.length) return;

    const eventId = `evt_${randomUUID().replace(/-/g, "")}`;
    // Sérialisation seulement s'il y a un abonné, et dans le try : une donnée
    // inattendue ne fait jamais échouer l'action métier.
    const payload = { id: eventId, type: event, createdAt: new Date().toISOString(), data: await buildData() } as Prisma.InputJsonValue;
    const created = await prisma.webhookDelivery.createManyAndReturn({
      data: webhooks.map((w) => ({ societyId, webhookId: w.id, eventId, event, payload })),
      select: { id: true },
    });
    runAfterResponse("webhooks.emit", async () => {
      for (const { id } of created) {
        try {
          await deliverWebhook(id);
        } catch (error) {
          reportError("webhooks.deliver", error, { deliveryId: id });
        }
      }
    });
  } catch (error) {
    reportError("webhooks.emit", error, { societyId, event });
  }
}
