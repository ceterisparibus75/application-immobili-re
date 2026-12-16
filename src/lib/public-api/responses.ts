import { NextResponse } from "next/server";

/**
 * Format d'erreur uniforme de l'API publique v1 (schéma `Error` de
 * `src/lib/openapi.ts`) : `{ error: { code, message, details? } }`, messages en
 * français.
 */
export const PUBLIC_API_ERROR_CODES = {
  UNAUTHENTICATED: 401,
  INVALID_API_KEY: 401,
  API_KEY_REVOKED: 401,
  PLAN_REQUIRED: 403,
  READ_ONLY_API_KEY: 403,
  SUBSCRIPTION_INACTIVE: 403,
  NOT_FOUND: 404,
  VALIDATION_ERROR: 400,
  INVALID_WEBHOOK_URL: 400,
  WEBHOOK_LIMIT: 422,
  RATE_LIMIT: 429,
  INTERNAL_ERROR: 500,
} as const;

export type PublicApiErrorCode = keyof typeof PUBLIC_API_ERROR_CODES;

const NO_STORE = { "Cache-Control": "no-store" };

export function apiError(
  code: PublicApiErrorCode,
  message: string,
  options: { details?: unknown; headers?: Record<string, string> } = {}
): NextResponse {
  const body: { error: { code: string; message: string; details?: unknown } } = { error: { code, message } };
  if (options.details !== undefined) body.error.details = options.details;
  return NextResponse.json(body, {
    status: PUBLIC_API_ERROR_CODES[code],
    headers: { ...NO_STORE, ...(options.headers ?? {}) },
  });
}

export function apiJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function rateLimited(reset: number): NextResponse {
  const retryAfter = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
  return apiError("RATE_LIMIT", "Trop de requêtes. Réessayez dans quelques secondes.", {
    headers: { "Retry-After": String(retryAfter) },
  });
}

// ─── Pagination ────────────────────────────────────────────────────────────────

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export type Pagination = { page: number; pageSize: number; skip: number; take: number };

function parsePositiveInt(raw: string | null): number | null | "invalid" {
  if (raw === null || raw === "") return null;
  if (!/^\d+$/.test(raw)) return "invalid";
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : "invalid";
}

/**
 * Pagination obligatoire : `page` (≥ 1, défaut 1) et `pageSize` (1 à 100,
 * défaut 20). Une valeur invalide ou trop grande est refusée (400), jamais
 * corrigée en silence.
 */
export function parsePagination(params: URLSearchParams): Pagination | NextResponse {
  const page = parsePositiveInt(params.get("page"));
  const pageSize = parsePositiveInt(params.get("pageSize"));
  if (page === "invalid") {
    return apiError("VALIDATION_ERROR", "Le paramètre « page » doit être un entier supérieur ou égal à 1.");
  }
  if (pageSize === "invalid" || (pageSize !== null && pageSize > MAX_PAGE_SIZE)) {
    return apiError("VALIDATION_ERROR", `Le paramètre « pageSize » doit être un entier compris entre 1 et ${MAX_PAGE_SIZE}.`);
  }
  const p = page ?? 1;
  const size = pageSize ?? DEFAULT_PAGE_SIZE;
  if ((p - 1) * size > 1_000_000) {
    return apiError("VALIDATION_ERROR", "Le paramètre « page » est trop grand.");
  }
  return { page: p, pageSize: size, skip: (p - 1) * size, take: size };
}

export function paginated<T>(data: T[], total: number, pagination: Pagination): NextResponse {
  return apiJson({
    data,
    meta: {
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
      totalPages: Math.ceil(total / pagination.pageSize),
    },
  });
}

/** Lit un paramètre d'énumération facultatif ; valeur inconnue → 400. */
export function parseEnumParam<T extends string>(
  params: URLSearchParams,
  name: string,
  allowed: readonly T[]
): T | undefined | NextResponse {
  const raw = params.get(name);
  if (raw === null || raw === "") return undefined;
  if ((allowed as readonly string[]).includes(raw)) return raw as T;
  return apiError("VALIDATION_ERROR", `Valeur invalide pour « ${name} ». Valeurs acceptées : ${allowed.join(", ")}.`);
}

/** Lit une date facultative au format AAAA-MM-JJ ; valeur invalide → 400. */
export function parseDateParam(params: URLSearchParams, name: string): Date | undefined | NextResponse {
  const raw = params.get(name);
  if (raw === null || raw === "") return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const date = new Date(`${raw}T00:00:00.000Z`);
    if (!Number.isNaN(date.getTime()) && date.toISOString().startsWith(raw)) return date;
  }
  return apiError("VALIDATION_ERROR", `Le paramètre « ${name} » doit être une date au format AAAA-MM-JJ.`);
}

/** Identifiant de ressource reçu dans le chemin : forme raisonnable, sinon 404 direct. */
export function isPlausibleId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(id);
}
