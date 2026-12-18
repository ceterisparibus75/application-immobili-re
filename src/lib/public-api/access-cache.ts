import { checkApiAccess, type ApiAccessCheck } from "@/lib/plan-limits";
import { getRateLimitRedis } from "@/lib/rate-limit";
import { reportError } from "@/lib/non-blocking-log";

/**
 * Cache court du contrôle d'offre de l'API publique (`checkApiAccess` :
 * exemption, abonnement actif — couverture par le propriétaire comprise —, plan
 * effectif ENTERPRISE), qui coûte plusieurs requêtes à chaque appel.
 *
 * - Clé = identifiant de la société (celle de la clé API authentifiée) ; la
 *   valeur ne contient que le résultat du contrôle de CETTE société : aucune
 *   donnée ne peut passer d'une société à l'autre.
 * - Durée : 60 s si l'accès est accordé, 15 s s'il est refusé.
 * - Stockage : Upstash Redis si configuré (production : partagé par toutes les
 *   instances, l'invalidation vaut partout), sinon mémoire de l'instance
 *   (développement, tests ; 1 000 sociétés au plus).
 * - Invalidation : `invalidateApiAccessCache(societyId)` à la révocation d'une
 *   clé ; `invalidateApiAccessCache()` (toutes les sociétés, par un numéro de
 *   génération) à tout changement d'abonnement — un abonnement de groupe
 *   couvre plusieurs sociétés. Au pire, un changement non signalé (ex.
 *   rattachement d'une société à un groupe) est vu au bout de 60 s.
 * - La clé API elle-même n'est PAS mise en cache : sa recherche, son empreinte
 *   et sa révocation sont relues à chaque requête (révocation immédiate).
 * - Panne du cache : contrôle direct, jamais d'accès accordé par défaut.
 */

export const API_ACCESS_ALLOWED_TTL_MS = 60_000;
export const API_ACCESS_DENIED_TTL_MS = 15_000;
const MEMORY_MAX_ENTRIES = 1_000;
const REDIS_GENERATION_KEY = "papi:access:gen";
const redisEntryKey = (societyId: string) => `papi:access:${societyId}`;

type CacheEntry = { gen: number; expiresAt: number; result: ApiAccessCheck };

const memory = new Map<string, CacheEntry>();
let memoryGeneration = 0;

function ttlFor(result: ApiAccessCheck): number {
  return result.allowed ? API_ACCESS_ALLOWED_TTL_MS : API_ACCESS_DENIED_TTL_MS;
}

/** Entrée relue valide : même génération, non expirée, résultat bien formé. */
function usable(entry: unknown, gen: number, now: number): ApiAccessCheck | null {
  if (!entry || typeof entry !== "object") return null;
  const e = entry as Partial<CacheEntry>;
  if (e.gen !== gen || typeof e.expiresAt !== "number" || e.expiresAt <= now) return null;
  const r = e.result as ApiAccessCheck | undefined;
  if (!r || typeof r !== "object") return null;
  if (r.allowed === true) return { allowed: true };
  if (r.allowed === false && (r.code === "PLAN_REQUIRED" || r.code === "SUBSCRIPTION_INACTIVE") && typeof r.message === "string") {
    return { allowed: false, code: r.code, message: r.message };
  }
  return null;
}

async function fromMemory(societyId: string): Promise<ApiAccessCheck> {
  const now = Date.now();
  const hit = usable(memory.get(societyId), memoryGeneration, now);
  if (hit) return hit;
  const gen = memoryGeneration;
  const result = await checkApiAccess(societyId);
  // Une invalidation survenue pendant le contrôle rend le résultat périmé : il n'est pas gardé.
  if (gen === memoryGeneration) {
    if (memory.size >= MEMORY_MAX_ENTRIES) {
      const oldest = memory.keys().next().value;
      if (oldest !== undefined) memory.delete(oldest);
    }
    memory.set(societyId, { gen, expiresAt: now + ttlFor(result), result });
  }
  return result;
}

export async function checkApiAccessCached(societyId: string): Promise<ApiAccessCheck> {
  const redis = getRateLimitRedis();
  if (!redis) return fromMemory(societyId);

  let gen: number;
  try {
    const [rawGen, entry] = await redis.mget<[unknown, unknown]>(REDIS_GENERATION_KEY, redisEntryKey(societyId));
    gen = Number(rawGen ?? 0) || 0;
    const hit = usable(entry, gen, Date.now());
    if (hit) return hit;
  } catch (error) {
    reportError("public-api.access-cache.read", error);
    return checkApiAccess(societyId);
  }

  const result = await checkApiAccess(societyId);
  try {
    const ttl = ttlFor(result);
    const entry: CacheEntry = { gen, expiresAt: Date.now() + ttl, result };
    await redis.set(redisEntryKey(societyId), entry, { px: ttl });
  } catch (error) {
    reportError("public-api.access-cache.write", error);
  }
  return result;
}

/**
 * Invalide le cache : d'une société (révocation de clé) ou de toutes
 * (changement d'abonnement). Ne lève jamais d'exception.
 */
export async function invalidateApiAccessCache(societyId?: string): Promise<void> {
  if (societyId) {
    memory.delete(societyId);
  } else {
    memoryGeneration++;
    memory.clear();
  }
  const redis = getRateLimitRedis();
  if (!redis) return;
  try {
    if (societyId) await redis.del(redisEntryKey(societyId));
    else await redis.incr(REDIS_GENERATION_KEY);
  } catch (error) {
    reportError("public-api.access-cache.invalidate", error, { societyId: societyId ?? "toutes" });
  }
}

/** Réservé aux tests : vide le cache en mémoire. */
export function resetApiAccessMemoryCacheForTests(): void {
  memory.clear();
  memoryGeneration = 0;
}
