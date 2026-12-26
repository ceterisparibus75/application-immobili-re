import { trustedIp } from "@/lib/trusted-ip";
import { withApiTenant } from "@/lib/public-api/tenant-db";
import { withPublicApi } from "@/lib/public-api/auth";
import { apiError, apiJson, paginated, parsePagination } from "@/lib/public-api/responses";
import { serializeWebhook, webhookSelect } from "@/lib/public-api/serializers";
import { createWebhookForSociety } from "@/lib/webhooks/manage";

/** Taille maximale du corps JSON accepté (création de webhook). */
const MAX_BODY_BYTES = 16 * 1024;

/** GET /api/v1/webhooks — webhooks de la société de la clé (jamais le secret). */
export async function GET(req: Request) {
  return withPublicApi(req, { label: "webhooks.list" }, async ({ societyId }) => {
    const pagination = parsePagination(new URL(req.url).searchParams);
    if (pagination instanceof Response) return pagination;

    const where = { societyId };
    const [rows, total] = await withApiTenant(societyId, prisma => Promise.all([
      prisma.webhook.findMany({
        where,
        select: webhookSelect,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: pagination.skip,
        take: pagination.take,
      }),
      prisma.webhook.count({ where }),
    ]));
    return paginated(rows.map(serializeWebhook), total, pagination);
  });
}

/**
 * POST /api/v1/webhooks — crée un webhook pour la société de la clé. URL HTTPS
 * publique obligatoire (protection SSRF) ; le secret de signature n'est rendu
 * qu'une fois, dans cette réponse.
 */
export async function POST(req: Request) {
  return withPublicApi(req, { label: "webhooks.create", write: true }, async (context) => {
    const raw = await req.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) {
      return apiError("VALIDATION_ERROR", "Corps de requête trop volumineux (16 Ko au plus).");
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return apiError("VALIDATION_ERROR", "Le corps de la requête doit être un objet JSON valide.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return apiError("VALIDATION_ERROR", "Le corps de la requête doit être un objet JSON valide.");
    }

    const result = await createWebhookForSociety(context.societyId, body, {
      apiKeyId: context.apiKeyId,
      apiKeyPrefix: context.apiKeyPrefix,
      ipAddress: trustedIp(req.headers) || undefined,
    });
    if (!result.ok) return apiError(result.code, result.message, result.details !== undefined ? { details: result.details } : {});
    return apiJson({ data: result.webhook }, 201);
  });
}
