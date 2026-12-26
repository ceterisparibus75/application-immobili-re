import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { env } from "@/lib/env";

let _redis: Redis | null = null;
/** Client Redis partagé (null si Upstash n'est pas configuré). Utilisé aussi par les quotas par société et l'anti-rejeu TOTP. */
export function getRateLimitRedis(): Redis | null {
  return getRedis();
}

function getRedis(): Redis | null {
  if (!_redis) {
    const url = env.UPSTASH_REDIS_REST_URL?.trim();
    const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
    if (url && token) {
      _redis = new Redis({ url, token });
    } else {
      return null;
    }
  }
  return _redis;
}

/**
 * Rate limiter en mémoire pour les environnements sans Redis.
 * Limite basique par IP avec fenêtre glissante.
 * La Map est purgée périodiquement pour éviter une fuite mémoire en serverless.
 */
class InMemoryRateLimiter {
  private store = new Map<string, { count: number; resetAt: number }>();
  private callCount = 0;
  private static readonly MAX_ENTRIES = 5_000;
  private static readonly CLEANUP_INTERVAL = 500;

  constructor(
    private maxRequests: number,
    private windowMs: number
  ) {}

  private evict(now: number): void {
    for (const [k, v] of this.store) {
      if (now > v.resetAt) this.store.delete(k);
    }
    // Si toujours trop grand (burst de nouvelles IPs), supprimer les plus anciens
    if (this.store.size > InMemoryRateLimiter.MAX_ENTRIES) {
      const toDelete = this.store.size - InMemoryRateLimiter.MAX_ENTRIES;
      let deleted = 0;
      for (const k of this.store.keys()) {
        this.store.delete(k);
        if (++deleted >= toDelete) break;
      }
    }
  }

  async limit(key: string): Promise<{ success: boolean; reset: number }> {
    const now = Date.now();

    if (++this.callCount % InMemoryRateLimiter.CLEANUP_INTERVAL === 0) {
      this.evict(now);
    }

    const entry = this.store.get(key);

    if (!entry || now > entry.resetAt) {
      this.store.set(key, { count: 1, resetAt: now + this.windowMs });
      return { success: true, reset: now + this.windowMs };
    }

    entry.count++;
    if (entry.count > this.maxRequests) {
      return { success: false, reset: entry.resetAt };
    }
    return { success: true, reset: entry.resetAt };
  }

  async resetUsedTokens(key: string): Promise<void> {
    this.store.delete(key);
  }
}

// Fallback in-memory limiters (pour dev/staging sans Redis)
const inMemoryLoginLimiter = new InMemoryRateLimiter(3, 10_000);
const inMemoryApiLimiter = new InMemoryRateLimiter(10, 10_000);
const inMemoryUserApiLimiter = new InMemoryRateLimiter(60, 10_000);
const inMemory2FALimiter = new InMemoryRateLimiter(5, 60_000);
const inMemoryPortalLimiter = new InMemoryRateLimiter(5, 300_000);

export type RateLimiterLike = {
  limit: (key: string) => Promise<{ success: boolean; reset: number }>;
  /** Remet le compteur à zéro (ex. : nouveau code envoyé). */
  resetUsedTokens?: (key: string) => Promise<void>;
};

/** Login : 3 tentatives par 10 secondes par IP */
export function getLoginRatelimit(): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(3, "10 s"),
      analytics: false,
      prefix: "rl:login",
    });
  }
  return inMemoryLoginLimiter;
}

/** API generale : 10 requetes par 10 secondes par IP */
export function getApiRatelimit(): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(10, "10 s"),
      analytics: false,
      prefix: "rl:api",
    });
  }
  return inMemoryApiLimiter;
}

/**
 * API de l'espace connecté : 60 requêtes par 10 secondes par utilisateur (clé
 * `user:<id>` lue dans le jeton de session, voir `selectApiRateLimit`). Une limite
 * par IP pénalisait tout un cabinet derrière la même adresse et l'utilisateur qui
 * ouvre plusieurs onglets.
 */
export function getUserApiRatelimit(): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(60, "10 s"),
      analytics: false,
      prefix: "rl:api-user",
    });
  }
  return inMemoryUserApiLimiter;
}

/** 2FA : 5 tentatives par minute par IP */
export function get2FARatelimit(): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(5, "60 s"),
      analytics: false,
      prefix: "rl:2fa",
    });
  }
  return inMemory2FALimiter;
}

/** Endpoints IA : 5 requêtes par minute par utilisateur connecté, sinon par IP (coût API élevé) */
const inMemoryAILimiter = new InMemoryRateLimiter(5, 60_000);
export function getAIRatelimit(): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(5, "60 s"),
      analytics: false,
      prefix: "rl:ai",
    });
  }
  return inMemoryAILimiter;
}

/** Portail locataire : 5 tentatives par 5 minutes par email */
export function getPortalRatelimit(): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(5, "300 s"),
      analytics: false,
      prefix: "rl:portal",
    });
  }
  return inMemoryPortalLimiter;
}

// ─── Limites par compte (clé = identifiant utilisateur ou courriel) ────────────

const ACCOUNT_WINDOW_MS = 15 * 60_000;
const inMemoryTotpAttemptLimiter = new InMemoryRateLimiter(5, ACCOUNT_WINDOW_MS);
const inMemorySignupConfirmAttemptLimiter = new InMemoryRateLimiter(5, ACCOUNT_WINDOW_MS);
const inMemoryPortalActivateAttemptLimiter = new InMemoryRateLimiter(5, ACCOUNT_WINDOW_MS);
const inMemoryPortalLoginAttemptLimiter = new InMemoryRateLimiter(5, ACCOUNT_WINDOW_MS);
const inMemorySignupLimiter = new InMemoryRateLimiter(10, 60_000);
const inMemoryDataroomViewerCodeLimiter = new InMemoryRateLimiter(5, ACCOUNT_WINDOW_MS);
const inMemoryDataroomViewerVerifyLimiter = new InMemoryRateLimiter(5, ACCOUNT_WINDOW_MS);

function accountLimiter(prefix: string, fallback: InMemoryRateLimiter): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(5, "15 m"),
      analytics: false,
      prefix,
    });
  }
  return fallback;
}

const inMemoryReauthAttemptLimiter = new InMemoryRateLimiter(5, ACCOUNT_WINDOW_MS);

/** Nouvelle authentification (changement d'IBAN) : 5 essais de mot de passe par 15 minutes par compte */
export function getReauthAttemptRatelimit(): RateLimiterLike {
  return accountLimiter("rl:acct:reauth", inMemoryReauthAttemptLimiter);
}

/** Second facteur (TOTP / code de secours) : 5 essais par 15 minutes par compte */
export function getTotpAttemptRatelimit(): RateLimiterLike {
  return accountLimiter("rl:acct:totp", inMemoryTotpAttemptLimiter);
}

/** Code de confirmation d'inscription : 5 essais par 15 minutes par courriel */
export function getSignupConfirmAttemptRatelimit(): RateLimiterLike {
  return accountLimiter("rl:acct:signup-confirm", inMemorySignupConfirmAttemptLimiter);
}

/** Activation du portail locataire : 5 essais par 15 minutes par courriel */
export function getPortalActivateAttemptRatelimit(): RateLimiterLike {
  return accountLimiter("rl:acct:portal-activate", inMemoryPortalActivateAttemptLimiter);
}

/** Connexion au portail (étape 2, code) : 5 essais par 15 minutes par courriel */
export function getPortalLoginAttemptRatelimit(): RateLimiterLike {
  return accountLimiter("rl:acct:portal-login", inMemoryPortalLoginAttemptLimiter);
}

const mailRequests = new InMemoryRateLimiter(3, 60 * 60_000);
export function getMailRequestRatelimit(): RateLimiterLike {
  return hourlyLimiter("rl:acct:mail", 3, mailRequests);
}

const registerRequests = new InMemoryRateLimiter(60, 60_000);
export function getDocumentRegisterRatelimit(): RateLimiterLike {
  const redis = getRedis();
  return redis ? new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(60, "1 m"), prefix: "rl:register" }) : registerRequests;
}

const cronRequests = new InMemoryRateLimiter(120, 60_000);
export function getCronRatelimit(): RateLimiterLike {
  const redis = getRedis();
  return redis ? new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(120, "1 m"), prefix: "rl:cron" }) : cronRequests;
}

const inMemoryPortalCodeRequestLimiter = new InMemoryRateLimiter(3, 60 * 60_000);
const inMemoryDataroomViewerRoomLimiter = new InMemoryRateLimiter(30, 60 * 60_000);

/** Limite à fenêtre glissante d'une heure (Upstash si configuré, sinon mémoire). */
function hourlyLimiter(prefix: string, count: number, fallback: InMemoryRateLimiter): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(count, "60 m"), analytics: false, prefix });
  }
  return fallback;
}

/**
 * Portail : 3 demandes de code de connexion par heure par adresse (revue du 20/12/2026).
 * Un nouveau code remet à zéro le compteur d'essais ; ce plafond borne donc les essais
 * à 20 par heure et par adresse (4 codes × 5), comme avant la remise à zéro.
 */
export function getPortalCodeRequestRatelimit(): RateLimiterLike {
  return hourlyLimiter("rl:acct:portal-code-request", 3, inMemoryPortalCodeRequestLimiter);
}

/** Dataroom « E-mail requis » : 30 codes envoyés par heure et par dataroom (protège le quota de courriels de la société). */
export function getDataroomViewerRoomRatelimit(): RateLimiterLike {
  return hourlyLimiter("rl:dataroom-viewer-room", 30, inMemoryDataroomViewerRoomLimiter);
}

/** Dataroom « E-mail requis » : 5 envois de code par 15 minutes par dataroom et adresse */
export function getDataroomViewerCodeRatelimit(): RateLimiterLike {
  return accountLimiter("rl:acct:dataroom-viewer-code", inMemoryDataroomViewerCodeLimiter);
}

/** Dataroom « E-mail requis » : 5 essais de code par 15 minutes par dataroom et adresse */
export function getDataroomViewerVerifyRatelimit(): RateLimiterLike {
  return accountLimiter("rl:acct:dataroom-viewer-verify", inMemoryDataroomViewerVerifyLimiter);
}

/** Inscription (pages /signup*, envois POST) : 10 requêtes par minute par IP */
export function getSignupRatelimit(): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(10, "60 s"),
      analytics: false,
      prefix: "rl:signup",
    });
  }
  return inMemorySignupLimiter;
}

// ─── API publique v1 (offre Enterprise, A247) ──────────────────────────────────
// Clé du compteur = identifiant de la clé API (jamais la clé elle-même). Les
// routes /api/v1/* sont publiques pour le proxy (aucune session) : elles se
// limitent elles-mêmes après authentification (src/lib/public-api/auth.ts).

const inMemoryPublicApiReadLimiter = new InMemoryRateLimiter(100, 60_000);
const inMemoryPublicApiWriteLimiter = new InMemoryRateLimiter(30, 60_000);
const inMemoryPublicApiAuthFailureLimiter = new InMemoryRateLimiter(20, 60_000);

/** API publique, lectures : 100 requêtes par minute par clé API. */
export function getPublicApiReadRatelimit(): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(100, "60 s"), analytics: false, prefix: "rl:papi-read" });
  }
  return inMemoryPublicApiReadLimiter;
}

/** API publique, écritures (webhooks) : 30 requêtes par minute par clé API. */
export function getPublicApiWriteRatelimit(): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(30, "60 s"), analytics: false, prefix: "rl:papi-write" });
  }
  return inMemoryPublicApiWriteLimiter;
}

/** API publique, échecs d'authentification : 20 par minute par adresse IP. */
export function getPublicApiAuthFailureRatelimit(): RateLimiterLike {
  const redis = getRedis();
  if (redis) {
    return new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(20, "60 s"), analytics: false, prefix: "rl:papi-fail" });
  }
  return inMemoryPublicApiAuthFailureLimiter;
}
