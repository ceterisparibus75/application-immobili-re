import { trustedIp } from "@/lib/trusted-ip";
import { NextResponse } from "next/server";
import { withPublicApi } from "@/lib/public-api/auth";
import { apiError, isPlausibleId } from "@/lib/public-api/responses";
import { deleteWebhookForSociety } from "@/lib/webhooks/manage";

/**
 * DELETE /api/v1/webhooks/{id} — supprime un webhook de la société de la clé.
 * Celui d'une autre société répond 404, comme un identifiant inconnu.
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withPublicApi(req, { label: "webhooks.delete", write: true }, async (context) => {
    const { id } = await params;
    if (!isPlausibleId(id)) return apiError("NOT_FOUND", "Webhook introuvable.");
    const deleted = await deleteWebhookForSociety(context.societyId, id, {
      apiKeyId: context.apiKeyId,
      apiKeyPrefix: context.apiKeyPrefix,
      ipAddress: trustedIp(req.headers) || undefined,
    });
    if (!deleted) return apiError("NOT_FOUND", "Webhook introuvable.");
    return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  });
}
