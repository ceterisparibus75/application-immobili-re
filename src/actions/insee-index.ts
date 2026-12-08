"use server";

import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { syncInseeIndexSeries, type InseeAnomaly } from "@/lib/insee-sync";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";

/**
 * Synchronise les indices INSEE depuis l'API BDM publique (bouton « Synchroniser »).
 * Logique partagée avec le cron : src/lib/insee-sync.ts.
 *
 * - `options.full` : import de l'historique complet (sinon les 12 dernières observations).
 * - Les valeurs modifiées a posteriori ou en variation > 10 % ne sont jamais écrasées :
 *   elles sont remontées dans `anomalies`.
 */
export async function syncInseeIndices(
  societyId: string,
  indexTypes?: string[],
  options: { full?: boolean } = {}
): Promise<
  ActionResult<{
    synced: Record<string, number>;
    errors: string[];
    anomalies: InseeAnomaly[];
  }>
> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const sync = await syncInseeIndexSeries({ indexTypes, full: options.full === true });

    const synced: Record<string, number> = {};
    const anomalies: InseeAnomaly[] = [];
    for (const [indexType, res] of Object.entries(sync.results)) {
      anomalies.push(...res.anomalies);
      if (!res.error) synced[indexType] = res.created + res.updated;
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "InseeIndex",
      entityId: "sync",
      details: {
        synced,
        errors: sync.errors,
        full: options.full === true,
        anomalyCount: sync.anomalyCount,
        anomalies: anomalies.map((a) => `${a.indexType} T${a.quarter} ${a.year} ${a.kind}`),
      },
    });

    revalidatePath("/indices");

    return { success: true, data: { synced, errors: sync.errors, anomalies } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[syncInseeIndices]", error);
    return {
      success: false,
      error: "Erreur lors de la synchronisation des indices INSEE",
    };
  }
}
