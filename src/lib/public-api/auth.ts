import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkApiAccess } from "@/lib/plan-limits";
import {
  getPublicApiAuthFailureRatelimit,
  getPublicApiReadRatelimit,
  getPublicApiWriteRatelimit,
} from "@/lib/rate-limit";
import { reportError } from "@/lib/non-blocking-log";
import { apiError, rateLimited } from "./responses";
import { apiKeyMatchesHash, parseApiKeyPrefix, readBearerKey } from "./keys";

/**
 * Authentification de l'API publique v1 par clé API (`Authorization: Bearer <clé>`).
 *
 * Ordre des contrôles :
 * 1. clé présente et bien formée (sinon 401, aucune requête en base) ;
 * 2. clé retrouvée par son préfixe, empreinte comparée en temps constant ;
 * 3. clé non révoquée (401) ;
 * 4. limite de débit PAR CLÉ (100 lectures / 30 écritures par minute → 429) ;
 * 5. offre Enterprise et abonnement actifs, vérifiés à chaque requête (403).
 * Chaque échec des étapes 1 à 3 est compté par adresse IP (20 / minute → 429).
 *
 * Le contexte rendu porte le `societyId` de la clé : TOUTE requête Prisma des
 * routes /api/v1 filtre par ce `societyId` (anti-IDOR). Aucune session
 * utilisateur n'est lue ni acceptée.
 */
export type PublicApiContext = {
  societyId: string;
  apiKeyId: string;
  apiKeyPrefix: string;
};

/** Fréquence maximale de mise à jour de `lastUsedAt` (évite une écriture par requête). */
const LAST_USED_REFRESH_MS = 5 * 60_000;

function clientIp(req: Request): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "inconnue"
  );
}

async function authFailure(req: Request, response: NextResponse): Promise<NextResponse> {
  try {
    const { success, reset } = await getPublicApiAuthFailureRatelimit().limit(`papi-fail:${clientIp(req)}`);
    if (!success) return rateLimited(reset);
  } catch (error) {
    reportError("public-api.auth-failure-ratelimit", error);
  }
  return response;
}

export async function authenticatePublicApiRequest(
  req: Request,
  options: { write?: boolean } = {}
): Promise<PublicApiContext | NextResponse> {
  const key = readBearerKey(req.headers.get("authorization"));
  if (!key) {
    return authFailure(
      req,
      apiError("UNAUTHENTICATED", "Authentification requise : transmettez votre clé API dans l'en-tête « Authorization: Bearer <clé> ».", {
        headers: { "WWW-Authenticate": 'Bearer realm="api"' },
      })
    );
  }

  const invalid = () =>
    authFailure(req, apiError("INVALID_API_KEY", "Clé API invalide.", { headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' } }));

  const prefix = parseApiKeyPrefix(key);
  if (!prefix) return invalid();

  const apiKey = await prisma.apiKey.findUnique({
    where: { prefix },
    select: { id: true, societyId: true, prefix: true, keyHash: true, revokedAt: true, lastUsedAt: true },
  });
  if (!apiKey || !apiKeyMatchesHash(key, apiKey.keyHash)) return invalid();

  if (apiKey.revokedAt) {
    return authFailure(
      req,
      apiError("API_KEY_REVOKED", "Cette clé API a été révoquée. Créez une nouvelle clé depuis Paramètres › Clés API et webhooks.", {
        headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
      })
    );
  }

  const limiter = options.write ? getPublicApiWriteRatelimit() : getPublicApiReadRatelimit();
  const { success, reset } = await limiter.limit(`key:${apiKey.id}`);
  if (!success) return rateLimited(reset);

  const access = await checkApiAccess(apiKey.societyId);
  if (!access.allowed) return apiError(access.code, access.message);

  if (!apiKey.lastUsedAt || Date.now() - apiKey.lastUsedAt.getTime() > LAST_USED_REFRESH_MS) {
    try {
      await prisma.apiKey.updateMany({
        where: { id: apiKey.id, societyId: apiKey.societyId },
        data: { lastUsedAt: new Date() },
      });
    } catch (error) {
      reportError("public-api.last-used", error, { apiKeyId: apiKey.id });
    }
  }

  return { societyId: apiKey.societyId, apiKeyId: apiKey.id, apiKeyPrefix: apiKey.prefix };
}

/**
 * Enveloppe commune des routes /api/v1 : authentification, puis gestionnaire,
 * avec une erreur 500 au format uniforme (et signalée à Sentry) en cas d'exception.
 */
export async function withPublicApi(
  req: Request,
  options: { write?: boolean; label: string },
  handler: (context: PublicApiContext) => Promise<NextResponse>
): Promise<NextResponse> {
  try {
    const context = await authenticatePublicApiRequest(req, options);
    if (context instanceof NextResponse) return context;
    return await handler(context);
  } catch (error) {
    reportError(`public-api.${options.label}`, error);
    return apiError("INTERNAL_ERROR", "Erreur interne du serveur. Réessayez plus tard.");
  }
}
