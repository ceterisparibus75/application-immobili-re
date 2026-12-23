"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { checkApiAccess } from "@/lib/plan-limits";
import { prisma } from "@/lib/prisma";
import {
  createApiKeyForSociety,
  listApiKeysForSociety,
  revokeApiKeyForSociety,
  type ApiKeySummary,
} from "@/lib/public-api/manage-keys";
import { createWebhookForSociety, deleteWebhookForSociety, setWebhookActiveForSociety } from "@/lib/webhooks/manage";

/**
 * Écran Paramètres › Clés API et webhooks (API publique v1, offre Enterprise).
 * Rôle ADMIN_SOCIETE minimum (super-administrateur compris) ; chaque action
 * revérifie l'offre Enterprise et l'abonnement actif.
 */

const PAGE_PATH = "/parametres/api";

type WebhookSummary = {
  id: string;
  url: string;
  events: string[];
  isActive: boolean;
  createdAt: string;
  via: "api" | "application";
  consecutiveFailures: number;
  disabledAt: string | null;
  disabledReason: string | null;
};

type DeliverySummary = {
  id: string;
  webhookUrl: string;
  event: string;
  status: "PENDING" | "SUCCEEDED" | "FAILED";
  attempts: number;
  responseStatus: number | null;
  lastError: string | null;
  createdAt: string;
  deliveredAt: string | null;
};

export type PublicApiOverview = {
  apiKeys: ApiKeySummary[];
  webhooks: WebhookSummary[];
  deliveries: DeliverySummary[];
};

function actionError(error: unknown, label: string, fallback: string): { success: false; error: string } {
  if (error instanceof UnauthenticatedActionError || error instanceof ForbiddenError) {
    return { success: false, error: error.message };
  }
  console.error(`[${label}]`, error);
  return { success: false, error: fallback };
}

async function requireApiAdmin(societyId: string, permission: "read" | "write") {
  const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission });
  const access = await checkApiAccess(societyId);
  return { context, access };
}

export async function getPublicApiOverview(societyId: string): Promise<ActionResult<PublicApiOverview>> {
  try {
    const { access } = await requireApiAdmin(societyId, "read");
    if (!access.allowed) return { success: false, error: access.message };

    const [apiKeys, webhooks, deliveries] = await Promise.all([
      listApiKeysForSociety(societyId),
      prisma.webhook.findMany({
        where: { societyId },
        select: {
          id: true,
          url: true,
          events: true,
          isActive: true,
          createdAt: true,
          apiKeyId: true,
          consecutiveFailures: true,
          disabledAt: true,
          disabledReason: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.webhookDelivery.findMany({
        where: { societyId },
        select: {
          id: true,
          event: true,
          status: true,
          attempts: true,
          responseStatus: true,
          lastError: true,
          createdAt: true,
          deliveredAt: true,
          webhook: { select: { url: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 30,
      }),
    ]);

    return {
      success: true,
      data: {
        apiKeys,
        webhooks: webhooks.map((w) => ({
          id: w.id,
          url: w.url,
          events: w.events,
          isActive: w.isActive,
          createdAt: w.createdAt.toISOString(),
          via: w.apiKeyId ? "api" : "application",
          consecutiveFailures: w.consecutiveFailures,
          disabledAt: w.disabledAt?.toISOString() ?? null,
          disabledReason: w.disabledReason,
        })),
        deliveries: deliveries.map((d) => ({
          id: d.id,
          webhookUrl: d.webhook.url,
          event: d.event,
          status: d.status,
          attempts: d.attempts,
          responseStatus: d.responseStatus,
          lastError: d.lastError,
          createdAt: d.createdAt.toISOString(),
          deliveredAt: d.deliveredAt?.toISOString() ?? null,
        })),
      },
    };
  } catch (error) {
    return actionError(error, "getPublicApiOverview", "Impossible de charger les clés API et les webhooks.");
  }
}

export async function createApiKey(
  societyId: string,
  name: string,
  options: { readOnly?: boolean } = {}
): Promise<ActionResult<{ id: string; prefix: string; key: string }>> {
  try {
    const { context, access } = await requireApiAdmin(societyId, "write");
    if (!access.allowed) return { success: false, error: access.message };

    const result = await createApiKeyForSociety(societyId, name, context.userId, { readOnly: options?.readOnly === true });
    if (!result.ok) return { success: false, error: result.message };
    revalidatePath(PAGE_PATH);
    return { success: true, data: { id: result.id, prefix: result.prefix, key: result.key } };
  } catch (error) {
    return actionError(error, "createApiKey", "Erreur lors de la création de la clé API.");
  }
}

export async function revokeApiKey(societyId: string, apiKeyId: string): Promise<ActionResult> {
  try {
    // La révocation reste possible même si l'offre n'est plus Enterprise.
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });
    const revoked = await revokeApiKeyForSociety(societyId, apiKeyId, context.userId);
    if (!revoked) return { success: false, error: "Clé introuvable ou déjà révoquée." };
    revalidatePath(PAGE_PATH);
    return { success: true };
  } catch (error) {
    return actionError(error, "revokeApiKey", "Erreur lors de la révocation de la clé API.");
  }
}

export async function createWebhook(
  societyId: string,
  input: { url: string; events: string[] }
): Promise<ActionResult<{ id: string; secret: string }>> {
  try {
    const { context, access } = await requireApiAdmin(societyId, "write");
    if (!access.allowed) return { success: false, error: access.message };

    const result = await createWebhookForSociety(societyId, input, { userId: context.userId });
    if (!result.ok) return { success: false, error: result.message };
    revalidatePath(PAGE_PATH);
    return { success: true, data: { id: result.webhook.id, secret: result.webhook.secret } };
  } catch (error) {
    return actionError(error, "createWebhook", "Erreur lors de la création du webhook.");
  }
}

export async function deleteWebhook(societyId: string, webhookId: string): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "delete" });
    const deleted = await deleteWebhookForSociety(societyId, webhookId, { userId: context.userId });
    if (!deleted) return { success: false, error: "Webhook introuvable." };
    revalidatePath(PAGE_PATH);
    return { success: true };
  } catch (error) {
    return actionError(error, "deleteWebhook", "Erreur lors de la suppression du webhook.");
  }
}

/**
 * Active ou désactive un webhook. La désactivation est toujours possible
 * (comme la suppression) ; la réactivation exige, comme la création, l'offre
 * Enterprise et un abonnement actif, et remet à zéro le compteur d'échecs
 * d'affilée.
 */
export async function setWebhookActive(societyId: string, webhookId: string, active: boolean): Promise<ActionResult> {
  try {
    if (typeof active !== "boolean") return { success: false, error: "État demandé invalide." };
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });
    if (active) {
      const access = await checkApiAccess(societyId);
      if (!access.allowed) return { success: false, error: access.message };
    }
    const updated = await setWebhookActiveForSociety(societyId, webhookId, active, { userId: context.userId });
    if (!updated) return { success: false, error: "Webhook introuvable." };
    revalidatePath(PAGE_PATH);
    return { success: true };
  } catch (error) {
    return actionError(
      error,
      "setWebhookActive",
      active ? "Erreur lors de la réactivation du webhook." : "Erreur lors de la désactivation du webhook."
    );
  }
}
