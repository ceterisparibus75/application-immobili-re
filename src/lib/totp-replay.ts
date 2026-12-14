import { getRateLimitRedis } from "@/lib/rate-limit";

/**
 * Anti-rejeu des codes TOTP : un code reste valide ~90 s (fenêtre ±1 pas de
 * 30 s). On mémorise par compte le dernier pas de temps accepté et l'on refuse
 * tout code d'un pas inférieur ou égal (même code rejoué, ou code plus ancien
 * intercepté). Redis en production (opération atomique), mémoire sinon.
 */

const KEY_PREFIX = "totp:last-step:";
/** Au-delà de la fenêtre de validité, l'entrée est inutile. */
const TTL_SECONDS = 180;

const CLAIM_SCRIPT = `
local last = tonumber(redis.call('GET', KEYS[1]) or '-1')
local step = tonumber(ARGV[1])
if step <= last then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
return 1
`;

const memoryLastStep = new Map<string, { step: number; expiresAt: number }>();

/**
 * Réserve le pas de temps `step` pour `userId`. Retourne false si un code de ce
 * pas (ou d'un pas plus récent) a déjà été accepté pour ce compte.
 */
export async function claimTotpStep(userId: string, step: number): Promise<boolean> {
  const key = `${KEY_PREFIX}${userId}`;
  const redis = getRateLimitRedis();
  if (redis) {
    try {
      const claimed = await redis.eval(CLAIM_SCRIPT, [key], [String(step), String(TTL_SECONDS)]);
      return Number(claimed) === 1;
    } catch (error) {
      // Panne Redis : la connexion n'est pas bloquée (le code reste vérifié et limité en essais).
      console.error("[totp-replay] Redis indisponible", error);
      return true;
    }
  }
  const now = Date.now();
  const entry = memoryLastStep.get(key);
  if (entry && entry.expiresAt > now && step <= entry.step) return false;
  memoryLastStep.set(key, { step, expiresAt: now + TTL_SECONDS * 1000 });
  if (memoryLastStep.size > 10_000) {
    for (const [k, v] of memoryLastStep) if (v.expiresAt <= now) memoryLastStep.delete(k);
  }
  return true;
}

/** Réservé aux tests. */
export function __resetTotpReplayMemory(): void {
  memoryLastStep.clear();
}
