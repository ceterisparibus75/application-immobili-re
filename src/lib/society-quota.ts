import { getRateLimitRedis } from "@/lib/rate-limit";
import { getSocietyUsageTier, type SocietyUsageTier } from "@/lib/plan-limits";
import type { PlanId } from "@/lib/stripe";

/**
 * Compteurs de consommation par société (appels IA par mois, courriels par jour).
 *
 * Stockage : Redis (Upstash) en production — clé `<prefixe>:<societyId>:<période>`,
 * incrément atomique puis annulation si le plafond est dépassé. Sans Redis
 * (développement), repli en mémoire du processus.
 *
 * Une panne Redis active un compteur de secours local :
 * le quota protège contre l'abus de coût, pas contre une fuite de données.
 */

export type QuotaLimits = { trial: number } & Record<PlanId, number>;

export type QuotaCheck =
  | { allowed: true; used: number; limit: number | null }
  | { allowed: false; used: number; limit: number; tier: SocietyUsageTier };

const memoryCounters = new Map<string, { value: number; expiresAt: number }>();

async function incrementCounter(key: string, units: number, ttlSeconds: number): Promise<number> {
  const redis = getRateLimitRedis();
  if (redis) {
    const used = await redis.incrby(key, units);
    // La valeur est acquise. Une panne de nettoyage ne change pas la décision.
    try { await redis.expire(key, ttlSeconds); }
    catch { console.error("[quota] expiration indisponible"); }
    return used;
  }
  return incrementLocal(key, units, ttlSeconds);
}

function incrementLocal(key: string, units: number, ttlSeconds: number) {
  const now = Date.now();
  const entry = memoryCounters.get(key);
  if (!entry || entry.expiresAt < now) {
    memoryCounters.set(key, { value: units, expiresAt: now + ttlSeconds * 1000 });
    return units;
  }
  entry.value += units;
  return entry.value;
}

async function decrementCounter(key: string, units: number): Promise<void> {
  const redis = getRateLimitRedis();
  if (redis) {
    await redis.decrby(key, units);
    return;
  }
  const entry = memoryCounters.get(key);
  if (entry) entry.value = Math.max(0, entry.value - units);
}

// Le niveau d'abonnement change rarement : petit cache pour éviter plusieurs
// requêtes (et une éventuelle synchronisation Stripe) à chaque appel.
const tierCache = new Map<string, { tier: SocietyUsageTier; expiresAt: number }>();
const TIER_CACHE_MS = 60_000;

async function resolveTier(societyId: string): Promise<SocietyUsageTier> {
  const cached = tierCache.get(societyId);
  if (cached && cached.expiresAt > Date.now()) return cached.tier;
  const tier = await getSocietyUsageTier(societyId);
  tierCache.set(societyId, { tier, expiresAt: Date.now() + TIER_CACHE_MS });
  if (tierCache.size > 5_000) tierCache.clear();
  return tier;
}

export function limitForTier(limits: QuotaLimits, tier: SocietyUsageTier): number | null {
  if (tier.exempt) return null;
  return tier.trial ? limits.trial : limits[tier.planId];
}

/**
 * Consomme `units` sur le compteur de la société pour la période donnée.
 * Refuse (sans consommer) si le plafond du niveau de la société serait dépassé.
 */
export async function consumeSocietyQuota(params: {
  prefix: string;
  societyId: string;
  period: string;
  ttlSeconds: number;
  limits: QuotaLimits;
  units?: number;
}): Promise<QuotaCheck> {
  const units = Math.max(1, Math.floor(params.units ?? 1));
  let tier: SocietyUsageTier;
  try {
    tier = await resolveTier(params.societyId);
  } catch (error) {
    console.error(`[quota:${params.prefix}] niveau d'abonnement introuvable`, error);
    tier = { exempt: false, planId: "STARTER", trial: true };
  }
  const limit = limitForTier(params.limits, tier);
  if (limit === null) return { allowed: true, used: 0, limit: null };

  const key = `${params.prefix}:${params.societyId}:${params.period}`;
  try {
    const used = await incrementCounter(key, units, params.ttlSeconds);
    if (used > limit) {
      try { await decrementCounter(key, units); }
      catch { console.error("[quota] annulation indisponible"); }
      return { allowed: false, used: used - units, limit, tier };
    }
    return { allowed: true, used, limit };
  } catch (error) {
    console.error(`[quota:${params.prefix}] compteur local de secours`, error);
    const localKey = "fallback:" + key;
    const used = incrementLocal(localKey, units, params.ttlSeconds);
    if (used <= limit) return { allowed: true, used, limit };
    memoryCounters.get(localKey)!.value -= units;
    return { allowed: false, used: used - units, limit, tier };
  }
}

/** Mois courant (UTC) au format AAAA-MM. */
export function currentMonthKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/** Jour courant (UTC) au format AAAA-MM-JJ. */
export function currentDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Réservé aux tests. */
export function __resetSocietyQuotaMemory(): void {
  memoryCounters.clear();
  tierCache.clear();
}
