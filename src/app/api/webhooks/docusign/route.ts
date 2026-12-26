import { recentDelivery, processDelivery, PendingDelivery } from "@/lib/webhook-delivery";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { validateWebhookSignature } from "@/lib/docusign";
import { createAuditLog } from "@/lib/audit";
import { enforceWebhookRateLimit } from "@/lib/webhook-rate-limit";
import {
  applySignatureStatusUpdate,
  attachEnvelopeAsSent,
  mapDocuSignStatus,
  parseEventDate,
  SIGNATURE_CORRELATION_FIELD,
} from "@/lib/signature-transitions";
import { archiveSignedDocument } from "@/lib/signature-archive";
import { runAfterResponse } from "@/lib/after-response";

// Téléchargement du PDF signé après la réponse (after) : marge au-delà du défaut.
export const maxDuration = 60;

/** Identifiant de la demande locale porté par le champ personnalisé de l'enveloppe. */
function correlationId(event: DocuSignConnectEvent): string | null {
  const fields = event.data?.envelopeSummary?.customFields?.textCustomFields ?? [];
  const field = fields.find((f) => f?.name === SIGNATURE_CORRELATION_FIELD);
  const value = typeof field?.value === "string" ? field.value.trim() : "";
  return value || null;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const rateLimitResponse = await enforceWebhookRateLimit(req, "docusign");
  if (rateLimitResponse) return rateLimitResponse;

  // 1. Lire le body brut pour la validation HMAC
  const rawBody = Buffer.from(await req.arrayBuffer());

  // 2. Valider la signature DocuSign Connect (HMAC-SHA256)
  const sig = req.headers.get("X-DocuSign-Signature-1") ?? "";
  if (!sig || !validateWebhookSignature(rawBody, sig)) {
    console.error("[docusign webhook] signature invalide");
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // 3. Parser l'evenement
  let event: DocuSignConnectEvent;
  try {
    event = JSON.parse(rawBody.toString("utf-8")) as DocuSignConnectEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!event || typeof event !== "object") return new NextResponse(null, { status: 400 });
  const summary = event.data?.envelopeSummary;
  const envelopeId = summary?.envelopeId ?? event.data?.envelopeId;
  const status = summary?.status;
  // Connect peut envoyer un événement sans inclure le résumé. Pour les NDA,
  // une relecture auprès du fournisseur suffit à déterminer le statut.
  if (typeof envelopeId !== "string" || !envelopeId || (!status && !roomId.test(envelopeId))) {
    return NextResponse.json({ ok: true }); // evenement ignorable
  }

  const generated = event.generatedDateTime ?? summary?.statusChangedDateTime;
  if (!recentDelivery(generated)) {
    return NextResponse.json({ error: "Événement invalide ou expiré" }, { status: 400 });
  }
  try {
    await processDelivery("docusign", JSON.stringify([envelopeId, status, generated]), () =>
      status ? handleEnvelope(event, envelopeId, status) : syncRoom(event, envelopeId));
  } catch (error) {
    if (error instanceof RoomUnavailable) {
      return new NextResponse(null, { status: 503, headers: { "Retry-After": "60" } });
    }
    if (!(error instanceof PendingDelivery)) throw error;
    // Une enveloppe externe peut demeurer inconnue. Après la fenêtre de
    // rattachement, acquitter sans mémoriser une livraison terminée.
    if (Date.now() - Date.parse(generated!) < 300_000) {
      return new NextResponse(null, { status: 503, headers: { "Retry-After": "60" } });
    }
  }
  return NextResponse.json({ ok: true });
}

const roomId = /^[0-9a-f-]{36}$/i;
class RoomUnavailable extends Error {}

async function syncRoom(event: DocuSignConnectEvent, envelopeId: string) {
  if (roomId.test(envelopeId)) {
    const { DATAROOM_FIELD, syncEnvelopeEvent } = await import("@/lib/dataroom-envelope");
    const correlation = event.data?.envelopeSummary?.customFields?.textCustomFields
      ?.find(f => f?.name === DATAROOM_FIELD)?.value;
    try {
      if (await syncEnvelopeEvent(envelopeId, correlation)) return;
    } catch {
      throw new RoomUnavailable();
    }
  }
  throw new PendingDelivery();
}

async function handleEnvelope(event: DocuSignConnectEvent, envelopeId: string, status: string) {
  const summary = event.data?.envelopeSummary;
  // 4. Trouver la demande en base, ou la rattacher par l'identifiant de
  //    corrélation (enveloppe envoyée dont l'identifiant n'a pas été enregistré).
  let signatureRequest = await prisma.signatureRequest.findUnique({
    where: { envelopeId },
    select: { id: true, societyId: true, status: true },
  });

  if (!signatureRequest) {
    const localId = correlationId(event);
    if (localId) {
      // A557 : enveloppe et SENT en une seule écriture (jamais une demande
      // « échec » ou « envoi en cours » dotée d'une enveloppe).
      if (await attachEnvelopeAsSent(prisma, localId, envelopeId)) {
        signatureRequest = await prisma.signatureRequest.findUnique({
          where: { id: localId },
          select: { id: true, societyId: true, status: true },
        });
      }
    }
  }

  if (!signatureRequest) {
    return syncRoom(event, envelopeId);
  }

  // 5. Statut inconnu : rien ne change, l'événement est journalisé.
  const internalStatus = mapDocuSignStatus(status);
  if (!internalStatus) {
    console.warn("[docusign webhook] statut inconnu ignoré", { envelopeId, status });
    await createAuditLog({
      societyId: signatureRequest.societyId,
      userId: undefined,
      action: "UPDATE",
      entity: "SignatureRequest",
      entityId: signatureRequest.id,
      details: { envelopeId, status, ignored: "statut DocuSign inconnu" },
    });
    return;
  }

  // 6. Transition monotone et conditionnelle (une notification tardive ou plus
  //    ancienne ne fait jamais régresser la demande). Une transition appliquée
  //    remet aussi le suivi des relectures à zéro (SIGNATURE_STATUS_CHECK_RESET,
  //    relecture R13) : une demande abandonnée devenue DELIVERED est de nouveau
  //    relue chaque jour.
  const eventAt = parseEventDate(event.generatedDateTime) ?? parseEventDate(summary?.statusChangedDateTime);
  const applied = await applySignatureStatusUpdate(prisma, signatureRequest.id, {
    next: internalStatus,
    eventAt,
    completedAt: parseEventDate(summary?.completedDateTime),
    declinedAt: parseEventDate(summary?.declinedDateTime),
    declineReason: summary?.recipients?.signers?.[0]?.declinedReason ?? null,
    voidedAt: parseEventDate(summary?.voidedDateTime),
    voidReason: summary?.voidedReason ?? null,
  });

  // 7. Audit log
  await createAuditLog({
    societyId: signatureRequest.societyId,
    userId: undefined,
    action: "UPDATE",
    entity: "SignatureRequest",
    entityId: signatureRequest.id,
    details: applied
      ? { envelopeId, status: internalStatus }
      : { envelopeId, status: internalStatus, ignored: `notification ignorée (statut actuel ${signatureRequest.status})` },
  });

  // 8. Signature terminée : archivage du PDF signé après la réponse
  //    (idempotent ; reprise quotidienne et bouton en cas d'échec).
  if (internalStatus === "COMPLETED") {
    const id = signatureRequest.id;
    runAfterResponse("docusign-archive", () => archiveSignedDocument(id));
  }

}

// ── Types pour le payload DocuSign Connect ────────────────────────

interface DocuSignConnectEvent {
  event?: string;
  generatedDateTime?: string;
  data?: {
    envelopeId?: string;
    envelopeSummary?: {
      envelopeId?: string;
      status?: string;
      statusChangedDateTime?: string;
      completedDateTime?: string;
      declinedDateTime?: string;
      voidedDateTime?: string;
      voidedReason?: string;
      customFields?: {
        textCustomFields?: Array<{ name?: string; value?: string }>;
      };
      recipients?: {
        signers?: Array<{ declinedReason?: string }>;
      };
    };
  };
}
