"use server";

import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { ForbiddenError, requireSuperAdmin } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import {
  INSEE_SERIES,
  INSEE_INDEX_TYPES,
  applyInseeSeries,
  fetchInseeSeries,
  syncInseeIndexSeries,
  type InseeAnomaly,
} from "@/lib/insee-sync";
import { acceptInseeAnomalySchema, type AcceptInseeAnomalyInput } from "@/validations/insee-index";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

/** Entrée du journal d'audit d'une synchronisation manuelle. */
const SYNC_AUDIT = { entity: "InseeIndex", entityId: "sync" } as const;
const VALUE_EPSILON = 1e-6;

function handleError(error: unknown, label: string, fallback: string): { success: false; error: string } {
  if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
  if (error instanceof ForbiddenError) return { success: false, error: error.message };
  console.error(`[${label}]`, error);
  return { success: false, error: fallback };
}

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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });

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
      ...SYNC_AUDIT,
      details: {
        synced,
        errors: sync.errors,
        full: options.full === true,
        anomalyCount: sync.anomalyCount,
        anomalies: anomalies.map((a) => `${a.indexType} T${a.quarter} ${a.year} ${a.kind}`),
        // Détail complet : relu par getLastInseeSyncAnomalies (onglets de /baux/revisions).
        anomalyDetails: anomalies,
      },
    });

    revalidatePath("/baux/revisions");
    revalidateSocietyAnalytics(societyId);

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

function isAnomaly(value: unknown): value is InseeAnomaly {
  if (!value || typeof value !== "object") return false;
  const a = value as Record<string, unknown>;
  return (
    typeof a.indexType === "string" &&
    (INSEE_INDEX_TYPES as readonly string[]).includes(a.indexType) &&
    typeof a.year === "number" &&
    typeof a.quarter === "number" &&
    (a.kind === "REVISED_VALUE" || a.kind === "QUARTERLY_JUMP") &&
    typeof a.receivedValue === "number" &&
    (a.storedValue === null || typeof a.storedValue === "number") &&
    typeof a.message === "string"
  );
}

export type LastInseeSyncAnomalies = {
  syncedAt: Date;
  /** Anomalies encore d'actualité (valeur toujours non appliquée en base) */
  anomalies: InseeAnomaly[];
};

/**
 * Anomalies de la dernière synchronisation manuelle de la société (journal
 * d'audit), réduites à celles qui ne sont pas encore résolues : valeur
 * corrigée toujours différente en base, ou trimestre toujours absent.
 * Réservé aux administrateurs (ADMIN_SOCIETE, SUPER_ADMIN).
 */
export async function getLastInseeSyncAnomalies(
  societyId: string,
): Promise<ActionResult<LastInseeSyncAnomalies | null>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "baux", permission: "read" });
    const last = await prisma.auditLog.findFirst({
      where: { societyId, ...SYNC_AUDIT },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true, details: true },
    });
    if (!last) return { success: true, data: null };

    const details = (last.details ?? {}) as Record<string, unknown>;
    const raw = Array.isArray(details.anomalyDetails) ? details.anomalyDetails : [];
    const candidates = raw.filter(isAnomaly);
    if (candidates.length === 0) return { success: true, data: { syncedAt: last.createdAt, anomalies: [] } };

    const stored = await prisma.inseeIndex.findMany({
      where: {
        OR: candidates.map((a) => ({
          indexType: a.indexType,
          year: a.year,
          quarter: a.quarter,
        })),
      },
      select: { indexType: true, year: true, quarter: true, value: true },
    });
    const storedValue = new Map(stored.map((s) => [`${s.indexType}-${s.year}-${s.quarter}`, s.value]));
    const anomalies = candidates.filter((a) => {
      const current = storedValue.get(`${a.indexType}-${a.year}-${a.quarter}`);
      if (current === undefined) return true;
      return Math.abs(current - a.receivedValue) >= VALUE_EPSILON;
    });
    return { success: true, data: { syncedAt: last.createdAt, anomalies } };
  } catch (error) {
    return handleError(error, "getLastInseeSyncAnomalies", "Erreur lors de la lecture des anomalies INSEE");
  }
}

/**
 * Force l'acceptation d'une valeur INSEE bloquée par le contrôle de
 * vraisemblance (option `acceptPeriods` de insee-sync, ciblée sur un seul
 * trimestre). La série est relue auprès de l'INSEE : la valeur n'est écrite
 * que si l'INSEE renvoie exactement la valeur confirmée. Les indices étant
 * communs à toutes les sociétés, l'action est réservée au super-administrateur,
 * exige une confirmation explicite et est tracée dans le journal d'audit.
 */
export async function acceptInseeAnomaly(
  societyId: string,
  input: AcceptInseeAnomalyInput,
): Promise<ActionResult<{ previousValue: number | null; acceptedValue: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "baux", permission: "write" });
    // Indices partagés par toutes les sociétés : réservé au super-administrateur.
    await requireSuperAdmin(context.userId);
    const parsed = acceptInseeAnomalySchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    const { indexType, year, quarter, receivedValue } = parsed.data;

    const where = { indexType, year, quarter } as const;
    const before = await prisma.inseeIndex.findFirst({ where, select: { value: true } });
    if (before && Math.abs(before.value - receivedValue) < VALUE_EPSILON) {
      return { success: false, error: "Cette valeur est déjà enregistrée" };
    }

    // Les synchros incrémentales portent sur 3 ans ; au-delà, historique complet.
    const full = new Date().getFullYear() - year >= 3;
    const data = await fetchInseeSeries(INSEE_SERIES[indexType], { full });
    const result = await applyInseeSeries(indexType, data, {
      acceptPeriods: [{ year, quarter, value: receivedValue }],
    });

    const after = await prisma.inseeIndex.findFirst({ where, select: { value: true } });
    if (!after || Math.abs(after.value - receivedValue) >= VALUE_EPSILON) {
      return {
        success: false,
        error: `L'INSEE ne renvoie plus la valeur ${receivedValue} pour ${indexType} T${quarter} ${year} : relancez une synchronisation.`,
      };
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "InseeIndex",
      entityId: `${indexType}-${year}-T${quarter}`,
      details: {
        event: "FORCE_ACCEPT_INSEE_VALUE",
        indexType,
        year,
        quarter,
        kind: before ? "REVISED_VALUE" : "QUARTERLY_JUMP",
        previousValue: before?.value ?? null,
        acceptedValue: receivedValue,
        confirmed: true,
        created: result.created,
        updated: result.updated,
        remainingAnomalies: result.anomalies.map((a) => `${a.indexType} T${a.quarter} ${a.year} ${a.kind}`),
      },
    });

    revalidatePath("/baux/revisions");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { previousValue: before?.value ?? null, acceptedValue: receivedValue } };
  } catch (error) {
    return handleError(error, "acceptInseeAnomaly", "Erreur lors de l'acceptation de la valeur INSEE");
  }
}

