import { createHmac, randomUUID } from "crypto";
import { NOT_DEMO_SOCIETY } from "@/lib/demo-society";
import { request as httpsRequest } from "https";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encryption";
import { reportError } from "@/lib/non-blocking-log";
import { runAfterResponse } from "@/lib/after-response";
import type { Prisma } from "@/generated/prisma/client";
import { checkWebhookUrlSyntax, createSafeLookup } from "./url-safety";
import { WEBHOOK_AUTO_DISABLED_REASON, WEBHOOK_DISABLE_THRESHOLD, type WebhookEvent } from "./events";
import { notifyWebhookDisabled } from "./notify";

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
 *
 * Désactivation automatique : après `WEBHOOK_DISABLE_THRESHOLD` essais échoués
 * d'affilée (toutes livraisons confondues ; un seul succès remet le compteur à
 * zéro), le webhook est désactivé (`disabledReason = "AUTO_FAILURES"`), ses
 * livraisons en attente sont abandonnées et les administrateurs de la société
 * sont prévenus (notification et courriel). La réactivation depuis l'écran
 * remet le compteur à zéro.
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
export const postWebhook: WebhookPoster = (url, body, headers) => sendSafeWebhook(url, body, headers, "POST");

export const sendSafeWebhook = (url: string, body: string, headers: Record<string, string>, method: "POST" | "GET"): Promise<PostResult> =>
  new Promise((resolve, reject) => {
    const syntax = checkWebhookUrlSyntax(url);
    if (!syntax.ok) {
      reject(new Error(syntax.reason));
      return;
    }
    const req = httpsRequest(
      syntax.url,
      {
        method,
        agent: false,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: method === "GET" ? {} : { ...headers, "Content-Length": Buffer.byteLength(body).toString() },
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
    req.end(method === "GET" ? undefined : body);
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
      webhook: { select: { id: true, societyId: true, url: true, isActive: true, secretEncrypted: true, consecutiveFailures: true } },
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
    if ((delivery.webhook.consecutiveFailures ?? 0) > 0) {
      await prisma.webhook.updateMany({
        where: { id: delivery.webhook.id, societyId: delivery.societyId },
        data: { consecutiveFailures: 0 },
      });
    }
    return "succeeded";
  }

  const disabledNow = await recordWebhookFailure(delivery.webhook.id, delivery.societyId, delivery.webhook.url, error);
  if (disabledNow) {
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "FAILED",
        attempts,
        responseStatus: status,
        nextAttemptAt: null,
        lastError: truncate(`${error} — webhook désactivé après ${WEBHOOK_DISABLE_THRESHOLD} échecs d'affilée.`),
      },
    });
    return "failed";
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

/**
 * Compte un essai échoué du webhook ; au seuil, le désactive (une seule fois,
 * mise à jour conditionnelle), abandonne ses livraisons en attente et prévient
 * les administrateurs. Retourne `true` si cet échec a désactivé le webhook.
 * Ne lève jamais d'exception.
 */
export async function recordWebhookFailure(webhookId: string, societyId: string, url: string, lastError: string): Promise<boolean> {
  try {
    const counted = await prisma.webhook.update({
      where: { id: webhookId },
      data: { consecutiveFailures: { increment: 1 } },
      select: { consecutiveFailures: true, isActive: true },
    });
    if (!counted.isActive || counted.consecutiveFailures < WEBHOOK_DISABLE_THRESHOLD) return false;

    const disabled = await prisma.webhook.updateMany({
      where: { id: webhookId, societyId, isActive: true },
      data: { isActive: false, disabledAt: new Date(), disabledReason: WEBHOOK_AUTO_DISABLED_REASON },
    });
    if (disabled.count !== 1) return false;

    await prisma.webhookDelivery.updateMany({
      where: { webhookId, societyId, status: "PENDING" },
      data: { status: "FAILED", nextAttemptAt: null, lastError: "Webhook désactivé après une série d'échecs : livraison abandonnée." },
    });
    await notifyWebhookDisabled({ societyId, webhookId, url, failures: counted.consecutiveFailures, lastError });
    return true;
  } catch (err) {
    reportError("webhooks.record-failure", err, { webhookId });
    return false;
  }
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
 * Émet un ou plusieurs événements du même type pour une société : une
 * livraison par élément et par webhook actif abonné, tentées après la réponse.
 * `buildItems` produit les ressources (sérialiseurs de l'API publique), appelé
 * seulement si un webhook est abonné ; chaque élément reçoit son propre
 * identifiant d'événement. La société de démonstration n'émet jamais rien.
 * Ne lève jamais d'exception (l'action métier qui l'appelle ne doit pas
 * échouer à cause d'un webhook).
 *
 * ⚠️ À appeler APRÈS la transaction métier réussie (jamais dans `$transaction`) :
 * un événement ne doit jamais annoncer une écriture annulée.
 */
export async function emitWebhookEvents(
  societyId: string,
  event: WebhookEvent,
  buildItems: () => Array<Record<string, unknown>> | Promise<Array<Record<string, unknown>>>
): Promise<void> {
  try {
    const webhooks = await prisma.webhook.findMany({
      where: { societyId, isActive: true, events: { has: event }, society: NOT_DEMO_SOCIETY },
      select: { id: true },
    });
    if (!webhooks?.length) return;

    // Sérialisation seulement s'il y a un abonné, et dans le try : une donnée
    // inattendue ne fait jamais échouer l'action métier.
    const items = await buildItems();
    if (!items?.length) return;
    const createdAt = new Date().toISOString();
    const data = items.flatMap((item) => {
      const eventId = `evt_${randomUUID().replace(/-/g, "")}`;
      const payload = { id: eventId, type: event, createdAt, data: item } as Prisma.InputJsonValue;
      return webhooks.map((w) => ({ societyId, webhookId: w.id, eventId, event, payload }));
    });
    const created = await prisma.webhookDelivery.createManyAndReturn({ data, select: { id: true } });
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

/** Émet un événement unique (voir `emitWebhookEvents`). */
export async function emitWebhookEvent(
  societyId: string,
  event: WebhookEvent,
  buildData: () => Record<string, unknown> | Promise<Record<string, unknown>>
): Promise<void> {
  await emitWebhookEvents(societyId, event, async () => [await buildData()]);
}
