"use server";

import { prisma } from "@/lib/prisma";
import { createAuditLogsForUserSocieties } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { UnauthenticatedActionError } from "@/lib/action-society";
import { reportError } from "@/lib/non-blocking-log";
import { Prisma } from "@/generated/prisma/client";
import {
  normalizePreferencesForStorage,
  parseNotificationPreferences,
  type NotificationPreferences,
} from "@/lib/notification-preferences";

/** Fréquence du résumé par courriel : quotidien, hebdomadaire (lundi) ou aucun. */
export type DigestFrequency = "daily" | "weekly" | "none";

export interface UserPreferences {
  dailyDigestEnabled: boolean;
  dailyDigestLastSentAt: string | null;
  /** Décision du 16/12/2026 : résumé hebdomadaire et préférences par type et par canal. */
  weeklyDigestEnabled: boolean;
  digestFrequency: DigestFrequency;
  notificationPreferences: NotificationPreferences;
}

function digestFrequencyOf(user: { dailyDigestEnabled: boolean; weeklyDigestEnabled: boolean }): DigestFrequency {
  if (user.dailyDigestEnabled) return "daily";
  if (user.weeklyDigestEnabled) return "weekly";
  return "none";
}

/**
 * Lit les préférences de l'utilisateur courant.
 * Aucun contexte société requis — ce sont des préférences globales du compte.
 */
export async function getMyPreferences(): Promise<ActionResult<UserPreferences>> {
  try {
    const context = await requireAuthenticatedActionContext();
    const user = await prisma.user.findUnique({
      where: { id: context.userId },
      select: {
        dailyDigestEnabled: true,
        dailyDigestLastSentAt: true,
        weeklyDigestEnabled: true,
        notificationPreferences: true,
      },
    });
    if (!user) return { success: false, error: "Utilisateur introuvable" };
    return {
      success: true,
      data: {
        dailyDigestEnabled: user.dailyDigestEnabled,
        dailyDigestLastSentAt: user.dailyDigestLastSentAt?.toISOString() ?? null,
        weeklyDigestEnabled: user.weeklyDigestEnabled,
        digestFrequency: digestFrequencyOf(user),
        notificationPreferences: parseNotificationPreferences(user.notificationPreferences),
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    console.error("[getMyPreferences]", error);
    return { success: false, error: "Erreur lors de la récupération des préférences" };
  }
}

export async function toggleDailyDigest(enabled: boolean): Promise<ActionResult<UserPreferences>> {
  try {
    const context = await requireAuthenticatedActionContext();
    // Quotidien et hebdomadaire sont exclusifs : activer le quotidien coupe l'hebdomadaire.
    await prisma.user.update({
      where: { id: context.userId },
      data: enabled ? { dailyDigestEnabled: true, weeklyDigestEnabled: false } : { dailyDigestEnabled: false },
    });
    // Préférence globale du compte : audit répliqué sur toutes les sociétés
    // auxquelles l'utilisateur est rattaché, comme pour les événements auth.
    await createAuditLogsForUserSocieties({
      userId: context.userId,
      action: "UPDATE",
      entity: "User",
      entityId: context.userId,
      details: { action: "TOGGLE_DAILY_DIGEST", enabled },
    });
    revalidatePath("/parametres");
    return await getMyPreferences();
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    console.error("[toggleDailyDigest]", error);
    return { success: false, error: "Erreur lors de la modification" };
  }
}

/**
 * Enregistre la fréquence du résumé et les préférences par type et par canal (décision du
 * 16/12/2026, audit A497). Seuls les refus des canaux réellement émis et des alertes non
 * obligatoires sont stockés (`normalizePreferencesForStorage`) ; le résultat est la relecture
 * en base (`getMyPreferences`), que la page compare à son choix avant de confirmer.
 */
export async function saveNotificationPreferences(input: {
  digestFrequency: DigestFrequency;
  notificationPreferences: unknown;
}): Promise<ActionResult<UserPreferences>> {
  try {
    const context = await requireAuthenticatedActionContext();
    if (!["daily", "weekly", "none"].includes(input?.digestFrequency)) {
      return { success: false, error: "Fréquence du résumé invalide" };
    }
    const preferences = normalizePreferencesForStorage(input.notificationPreferences);
    const empty = Object.keys(preferences).length === 0;
    await prisma.user.update({
      where: { id: context.userId },
      data: {
        dailyDigestEnabled: input.digestFrequency === "daily",
        weeklyDigestEnabled: input.digestFrequency === "weekly",
        notificationPreferences: empty ? Prisma.DbNull : (preferences as Prisma.InputJsonValue),
      },
    });
    // Journal non bloquant : l'enregistrement est fait, la relecture ci-dessous le confirme.
    try {
      await createAuditLogsForUserSocieties({
        userId: context.userId,
        action: "UPDATE",
        entity: "User",
        entityId: context.userId,
        details: { action: "UPDATE_NOTIFICATION_PREFERENCES", digestFrequency: input.digestFrequency, preferences },
      });
    } catch (auditError) {
      reportError("user-preferences.audit", auditError, { userId: context.userId });
    }
    revalidatePath("/parametres");
    revalidatePath("/notifications/preferences");
    return await getMyPreferences();
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    console.error("[saveNotificationPreferences]", error);
    return { success: false, error: "Erreur lors de l'enregistrement des préférences" };
  }
}
