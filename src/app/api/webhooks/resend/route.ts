import { NextRequest, NextResponse } from "next/server";
import { Webhook } from "svix";
import { env } from "@/lib/env";
import { enforceWebhookRateLimit } from "@/lib/webhook-rate-limit";
import { applyResendDeliveryEvent } from "@/lib/email-delivery-proof";
import { applyChargeStatementDeliveryEvent } from "@/lib/charge-statement-delivery-events";
import { deliveryEventTransition, resendMessageId } from "@/lib/email-delivery-transitions";

export const dynamic = "force-dynamic";

type ResendWebhookEvent = {
  type: string;
  created_at?: string;
  data?: Record<string, unknown>;
};

function verifyResendWebhook(rawBody: string, request: NextRequest): ResendWebhookEvent | null {
  const secret = env.RESEND_WEBHOOK_SECRET;
  if (!secret) {
    console.error("[resend-webhook] RESEND_WEBHOOK_SECRET non configuré");
    return null;
  }

  const headers = {
    "svix-id": request.headers.get("svix-id") ?? request.headers.get("webhook-id") ?? "",
    "svix-timestamp": request.headers.get("svix-timestamp") ?? request.headers.get("webhook-timestamp") ?? "",
    "svix-signature": request.headers.get("svix-signature") ?? request.headers.get("webhook-signature") ?? "",
  };

  try {
    return new Webhook(secret).verify(rawBody, headers) as ResendWebhookEvent;
  } catch {
    console.error("[resend-webhook] Signature webhook invalide");
    return null;
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const rateLimitResponse = await enforceWebhookRateLimit(request, "resend");
  if (rateLimitResponse) return rateLimitResponse;

  const rawBody = await request.text();
  const event = verifyResendWebhook(rawBody, request);
  if (!event) {
    const status = env.RESEND_WEBHOOK_SECRET ? 401 : 500;
    return NextResponse.json({ error: "Webhook Resend non autorisé" }, { status });
  }

  // A229 : liste exacte des événements de remise (SDK resend 6.12, `WebhookEvent`),
  // `email.failed` et `email.suppressed` compris.
  if (!resendMessageId(event) || !deliveryEventTransition(event.type, event.data)) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  // Une erreur de base remonte en 500 : Resend renvoie alors l'événement, que
  // l'historique (une ligne par preuve et par identifiant) et les transitions
  // monotones rendent sans effet s'il avait déjà été appliqué.
  const providerEventId = request.headers.get("svix-id") ?? request.headers.get("webhook-id") ?? null;
  const genericProofResult = await applyResendDeliveryEvent({ providerEventId, event });
  const chargeResult = await applyChargeStatementDeliveryEvent({ providerEventId, event });

  return NextResponse.json({
    ok: true,
    matched: chargeResult.matched,
    applied: chargeResult.applied,
    genericMatched: genericProofResult.matched,
  });
}
