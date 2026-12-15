/**
 * Nouveaux essais des appels externes (IA Anthropic/OpenAI/Gemini, Resend),
 * plafonnés (15/12/2026) :
 * - nombre d'essais borné : `retries` (3 par défaut, soit 4 essais) jamais
 *   au-delà de `MAX_RETRIES` (5) quelle que soit l'option ;
 * - délai total d'attente borné : `maxTotalDelayMs` (30 s par défaut) — si
 *   l'attente suivante dépasse le reste du budget, l'erreur est levée tout de
 *   suite plutôt que d'attendre pour rien ;
 * - aucun nouvel essai sur une erreur définitive : statut 400, 401, 403, 404,
 *   413, 422, refus de contenu (filtre de sécurité), `x-should-retry: false` —
 *   même si `shouldRetry` répond oui ;
 * - délai croissant avec gigue : `baseDelayMs × 2^essai + aléa(0..baseDelayMs)`,
 *   plafonné à `maxDelayMs` ;
 * - `retry-after` / `retry-after-ms` respecté s'il est présent (secondes ou
 *   date HTTP), mais jamais au-delà de `maxDelayMs`.
 *
 * Les clients Anthropic qui passent par `withRetry` sont créés avec
 * `maxRetries: 0` : sinon les essais internes du SDK (2 par défaut) se
 * multipliaient avec ceux-ci (jusqu'à 12 appels pour une seule demande).
 *
 * Usage : await withRetry(() => anthropic.messages.create(...))
 */

export interface RetryOptions {
  /** Nouveaux essais après le premier appel (plafonné à MAX_RETRIES). */
  retries?: number;
  baseDelayMs?: number;
  /** Attente maximale entre deux essais (retry-after compris). */
  maxDelayMs?: number;
  /** Attente cumulée maximale sur l'ensemble des nouveaux essais. */
  maxTotalDelayMs?: number;
  shouldRetry?: (error: unknown) => boolean;
  /** Remplaçable pour les tests. */
  sleep?: (ms: number) => Promise<void>;
}

export const MAX_RETRIES = 5;
export const DEFAULT_RETRIES = 3;
export const DEFAULT_BASE_DELAY_MS = 300;
export const DEFAULT_MAX_DELAY_MS = 10_000;
export const DEFAULT_MAX_TOTAL_DELAY_MS = 30_000;

/** Statuts HTTP définitifs : un nouvel essai donnerait le même refus. */
const DEFINITIVE_STATUSES = new Set([400, 401, 403, 404, 413, 422]);
/** Statuts transitoires (529 = surcharge Anthropic). */
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);
/** Types d'erreur définitifs renvoyés dans le corps (Anthropic). */
const DEFINITIVE_ERROR_TYPES = new Set([
  "invalid_request_error",
  "authentication_error",
  "permission_error",
  "not_found_error",
  "request_too_large",
]);
/** Refus de contenu (filtres de sécurité Anthropic / OpenAI / Gemini). */
const CONTENT_REFUSAL_MARKERS = ["content_filter", "content filter", "content_policy", "refusal", "blocked due to safety"];
const CONTENT_REFUSAL_FINISH_REASONS = new Set(["SAFETY", "content_filter", "refusal"]);

type ErrorLike = {
  status?: unknown;
  statusCode?: unknown;
  headers?: unknown;
  message?: unknown;
  error?: unknown;
  finishReason?: unknown;
};

function asObject(error: unknown): ErrorLike | null {
  return error && typeof error === "object" ? (error as ErrorLike) : null;
}

function errorStatus(error: unknown): number | null {
  const e = asObject(error);
  if (!e) return null;
  if (typeof e.status === "number") return e.status;
  if (typeof e.statusCode === "number") return e.statusCode;
  return null;
}

/** En-tête de la réponse en erreur (objet `Headers` des SDK ou simple objet). */
function headerValue(error: unknown, name: string): string | null {
  const headers = asObject(error)?.headers;
  if (!headers || typeof headers !== "object") return null;
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name);
  const record = headers as Record<string, unknown>;
  const key = Object.keys(record).find((k) => k.toLowerCase() === name);
  const value = key ? record[key] : undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return null;
}

function errorMessage(error: unknown): string {
  const message = asObject(error)?.message;
  return typeof message === "string" ? message.toLowerCase() : "";
}

/** Type d'erreur du corps (Anthropic : `error.error.type` ou `error.type`). */
function bodyErrorType(error: unknown): string | null {
  const body = asObject(error)?.error;
  if (!body || typeof body !== "object") return null;
  const nested = (body as { error?: { type?: unknown } }).error?.type;
  const direct = (body as { type?: unknown }).type;
  const type = nested ?? direct;
  return typeof type === "string" ? type : null;
}

/**
 * Erreur définitive : jamais de nouvel essai (statut 400, 401, 403, 404, 413,
 * 422, refus de contenu, ou le fournisseur répond `x-should-retry: false`).
 */
export function isDefinitiveError(error: unknown): boolean {
  const status = errorStatus(error);
  if (status !== null && DEFINITIVE_STATUSES.has(status)) return true;
  if (headerValue(error, "x-should-retry") === "false") return true;
  const type = bodyErrorType(error);
  if (type && DEFINITIVE_ERROR_TYPES.has(type)) return true;
  const finishReason = asObject(error)?.finishReason;
  if (typeof finishReason === "string" && CONTENT_REFUSAL_FINISH_REASONS.has(finishReason)) return true;
  const msg = errorMessage(error);
  return CONTENT_REFUSAL_MARKERS.some((marker) => msg.includes(marker));
}

/** Erreur transitoire : coupure réseau, délai dépassé, 408/429/5xx/529. */
export function isRetryableError(error: unknown): boolean {
  if (isDefinitiveError(error)) return false;
  const status = errorStatus(error);
  if (status !== null && RETRYABLE_STATUSES.has(status)) return true;
  if (headerValue(error, "x-should-retry") === "true") return true;
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return (
    msg.includes("econnreset") ||
    msg.includes("enotfound") ||
    msg.includes("etimedout") ||
    msg.includes("socket") ||
    // Erreurs de connexion des SDK IA (APIConnectionError / APIConnectionTimeoutError).
    msg.includes("connection error") ||
    msg.includes("request timed out") ||
    msg.includes("fetch failed")
  );
}

/** Attente demandée par le fournisseur (ms), ou null si absente ou illisible. */
export function retryAfterMs(error: unknown, now: number = Date.now()): number | null {
  const ms = headerValue(error, "retry-after-ms");
  if (ms !== null && ms.trim() !== "") {
    const value = Number(ms);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  const raw = headerValue(error, "retry-after");
  if (raw === null || raw.trim() === "") return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.max(0, date - now);
  return null;
}

/** Attente avant le nouvel essai qui suit l'échec n° `attempt` (0 = premier appel). */
export function computeRetryDelay(
  error: unknown,
  attempt: number,
  options: { baseDelayMs: number; maxDelayMs: number; random?: () => number },
): number {
  const random = options.random ?? Math.random;
  const backoff = options.baseDelayMs * 2 ** attempt + random() * options.baseDelayMs;
  const asked = retryAfterMs(error);
  const delay = asked !== null ? Math.max(backoff, asked) : backoff;
  return Math.min(delay, options.maxDelayMs);
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const {
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
    maxDelayMs = DEFAULT_MAX_DELAY_MS,
    maxTotalDelayMs = DEFAULT_MAX_TOTAL_DELAY_MS,
    shouldRetry = isRetryableError,
    sleep = defaultSleep,
  } = options;
  const retries = Math.max(0, Math.min(options.retries ?? DEFAULT_RETRIES, MAX_RETRIES));

  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= retries || isDefinitiveError(error) || !shouldRetry(error)) throw error;
      const delay = computeRetryDelay(error, attempt, { baseDelayMs, maxDelayMs });
      // Budget total dépassé : l'erreur est rendue maintenant plutôt qu'après une attente inutile.
      if (waited + delay > maxTotalDelayMs) throw error;
      waited += delay;
      await sleep(delay);
    }
  }
}
