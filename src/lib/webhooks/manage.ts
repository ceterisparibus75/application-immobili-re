import { withApiTenant } from "@/lib/public-api/tenant-db";
import { randomBytes } from "crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encryption";
import { createAuditLog } from "@/lib/audit";
import { serializeWebhook, webhookSelect } from "@/lib/public-api/serializers";
import { checkWebhookUrl } from "./url-safety";
import { WEBHOOK_EVENTS, WEBHOOK_MANUAL_DISABLED_REASON } from "./events";

/**
 * Création et suppression des webhooks, communes à l'API publique
 * (`/api/v1/webhooks`) et à l'écran Paramètres › Clés API et webhooks.
 * Fonctions internes sans contrôle d'accès : l'appelant a déjà prouvé la
 * société (clé API ou rôle ADMIN_SOCIETE). Jamais dans un fichier "use server".
 */

export const MAX_WEBHOOKS_PER_SOCIETY = 10;

export const createWebhookSchema = z.object({
  url: z.string({ required_error: "L'URL est obligatoire." }).trim().min(1, "L'URL est obligatoire.").max(2048, "L'URL dépasse 2 048 caractères."),
  events: z
    .array(z.string(), { required_error: "Indiquez au moins un événement.", invalid_type_error: "« events » doit être une liste." })
    .min(1, "Indiquez au moins un événement.")
    .max(WEBHOOK_EVENTS.length, "Trop d'événements.")
    .superRefine((events, ctx) => {
      const unknown = events.filter((e) => !(WEBHOOK_EVENTS as readonly string[]).includes(e));
      if (unknown.length === 0) return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Événement(s) inconnu(s) : ${unknown.join(", ")}. Événements disponibles : ${WEBHOOK_EVENTS.join(", ")}.`,
      });
    }),
});

export type CreateWebhookInput = z.infer<typeof createWebhookSchema>;

export type WebhookActor = { userId?: string | null; apiKeyId?: string | null; apiKeyPrefix?: string | null; ipAddress?: string };

export type CreateWebhookResult =
  | { ok: true; webhook: ReturnType<typeof serializeWebhook> & { secret: string } }
  | { ok: false; code: "VALIDATION_ERROR" | "INVALID_WEBHOOK_URL" | "WEBHOOK_LIMIT"; message: string; details?: unknown };

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

export async function createWebhookForSociety(
  societyId: string,
  input: unknown,
  actor: WebhookActor
): Promise<CreateWebhookResult> {
  const parsed = createWebhookSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: parsed.error.errors.map((e) => e.message).join(" "),
      details: parsed.error.errors.map((e) => ({ champ: e.path.join("."), message: e.message })),
    };
  }

  const urlCheck = await checkWebhookUrl(parsed.data.url);
  if (!urlCheck.ok) return { ok: false, code: "INVALID_WEBHOOK_URL", message: urlCheck.reason };

  const secret = generateWebhookSecret();
  const events = [...new Set(parsed.data.events)];
  const webhook = await withApiTenant(societyId, async tx => {
    // Une seule création à la fois par société. Le comptage suivant doit
    // observer le commit du précédent détenteur du verrou (READ COMMITTED).
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${societyId}, 81203))`;
    const count = await tx.webhook.count({ where: { societyId } });
    if (count >= MAX_WEBHOOKS_PER_SOCIETY) return null;
    return tx.webhook.create({
      data: {
        societyId,
        url: urlCheck.url.toString(),
        events,
        secretEncrypted: encrypt(secret),
        createdById: actor.userId ?? null,
        apiKeyId: actor.apiKeyId ?? null,
      },
      select: webhookSelect,
    });
  });
  if (!webhook) {
    return {
      ok: false,
      code: "WEBHOOK_LIMIT",
      message: `Limite de ${MAX_WEBHOOKS_PER_SOCIETY} webhooks par société atteinte : supprimez-en un avant d'en créer un autre.`,
    };
  }

  await createAuditLog({
    societyId,
    userId: actor.userId ?? undefined,
    action: "CREATE",
    entity: "Webhook",
    entityId: webhook.id,
    details: { url: webhook.url, events, via: actor.apiKeyId ? "api" : "application", apiKeyPrefix: actor.apiKeyPrefix ?? undefined },
    ipAddress: actor.ipAddress,
  });

  return { ok: true, webhook: { ...serializeWebhook(webhook), secret } };
}

/** Supprime un webhook de la société (404 logique si absent ou d'une autre société). */
export async function deleteWebhookForSociety(societyId: string, webhookId: string, actor: WebhookActor): Promise<boolean> {
  const existing = await withApiTenant(societyId, async tx => {
    const row = await tx.webhook.findFirst({
      where: { id: webhookId, societyId },
      select: { id: true, url: true },
    });
    if (!row) return null;
    const result = await tx.webhook.deleteMany({ where: { id: webhookId, societyId } });
    return result.count === 1 ? row : null;
  });
  if (!existing) return false;

  await createAuditLog({
    societyId,
    userId: actor.userId ?? undefined,
    action: "DELETE",
    entity: "Webhook",
    entityId: webhookId,
    details: { url: existing.url, via: actor.apiKeyId ? "api" : "application", apiKeyPrefix: actor.apiKeyPrefix ?? undefined },
    ipAddress: actor.ipAddress,
  });
  return true;
}

/**
 * Active ou désactive un webhook de la société. La réactivation remet à zéro
 * le compteur d'échecs d'affilée et efface le motif de désactivation ; la
 * désactivation manuelle est datée (motif MANUAL). `false` si le webhook est
 * absent ou d'une autre société.
 */
export async function setWebhookActiveForSociety(
  societyId: string,
  webhookId: string,
  active: boolean,
  actor: WebhookActor
): Promise<boolean> {
  const existing = await prisma.webhook.findFirst({
    where: { id: webhookId, societyId },
    select: { id: true, url: true, isActive: true, consecutiveFailures: true, disabledReason: true },
  });
  if (!existing) return false;

  const result = await prisma.webhook.updateMany({
    where: { id: webhookId, societyId },
    data: active
      ? { isActive: true, consecutiveFailures: 0, disabledAt: null, disabledReason: null }
      : { isActive: false, disabledAt: new Date(), disabledReason: WEBHOOK_MANUAL_DISABLED_REASON },
  });
  if (result.count === 0) return false;

  await createAuditLog({
    societyId,
    userId: actor.userId ?? undefined,
    action: "UPDATE",
    entity: "Webhook",
    entityId: webhookId,
    details: {
      url: existing.url,
      active,
      previousActive: existing.isActive,
      ...(active ? { failuresReset: existing.consecutiveFailures, previousDisabledReason: existing.disabledReason } : {}),
      via: actor.apiKeyId ? "api" : "application",
      apiKeyPrefix: actor.apiKeyPrefix ?? undefined,
    },
    ipAddress: actor.ipAddress,
  });
  return true;
}
