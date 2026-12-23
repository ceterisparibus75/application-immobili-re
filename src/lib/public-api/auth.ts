import { trustedIp } from "@/lib/trusted-ip";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkApiAccessCached } from "./access-cache";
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
 * 4. clé en lecture seule : toute requête d'écriture refusée (403
 *    READ_ONLY_API_KEY). Contrôle CENTRAL : est une écriture toute méthode
 *    autre que GET, HEAD et OPTIONS, ou toute route déclarée `write: true` ;
 *    aucune route n'a à le refaire ;
 * 5. limite de débit PAR CLÉ (100 lectures / 30 écritures par minute → 429) ;
 * 6. offre Enterprise et abonnement actifs (403), via un cache court par
 *    société (`./access-cache.ts`, 60 s, invalidé à la révocation d'une clé et
 *    à tout changement d'abonnement).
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
  readOnly: boolean;
};

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Requête d'écriture : méthode autre que GET/HEAD/OPTIONS, ou route déclarée `write`. */
export function isWriteRequest(req: Request, options: { write?: boolean } = {}): boolean {
  return options.write === true || !READ_METHODS.has((req.method || "GET").toUpperCase());
}

export const READ_ONLY_API_KEY_MESSAGE =
  "Cette clé API est en lecture seule : elle ne permet ni de créer, ni de modifier, ni de supprimer des données. Utilisez une clé avec accès en écriture, créée depuis Paramètres › Clés API et webhooks.";

/** Fréquence maximale de mise à jour de `lastUsedAt` (évite une écriture par requête). */
const LAST_USED_REFRESH_MS = 5 * 60_000;

function clientIp(req: Request): string {
  return (
    trustedIp(req.headers) ||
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
    select: { id: true, societyId: true, prefix: true, keyHash: true, revokedAt: true, lastUsedAt: true, readOnly: true },
  });
  if (!apiKey || !apiKeyMatchesHash(key, apiKey.keyHash)) return invalid();

  if (!apiKey.societyId?.trim() || typeof apiKey.readOnly !== "boolean") return invalid();
  if (apiKey.revokedAt) {
    return authFailure(
      req,
      apiError("API_KEY_REVOKED", "Cette clé API a été révoquée. Créez une nouvelle clé depuis Paramètres › Clés API et webhooks.", {
        headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
      })
    );
  }

  const write = isWriteRequest(req, options);
  if (write && apiKey.readOnly) return apiError("READ_ONLY_API_KEY", READ_ONLY_API_KEY_MESSAGE);

  const limiter = write ? getPublicApiWriteRatelimit() : getPublicApiReadRatelimit();
  const { success, reset } = await limiter.limit(`key:${apiKey.id}`);
  if (!success) return rateLimited(reset);

  const access = await checkApiAccessCached(apiKey.societyId);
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

  return { societyId: apiKey.societyId, apiKeyId: apiKey.id, apiKeyPrefix: apiKey.prefix, readOnly: apiKey.readOnly === true };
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
