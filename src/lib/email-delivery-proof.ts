import { createHash } from "crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  deliveryEventTransition,
  deliveryTransitionData,
  deliveryTransitionWhere,
  EMAIL_PROOF_TAG,
  resendEventDate,
  resendMessageId,
  resendTag,
} from "@/lib/email-delivery-transitions";

export type EmailDeliveryProofContext = {
  societyId?: string | null;
  sentById?: string | null;
  entityType: string;
  entityId?: string | null;
  tenantId?: string | null;
  leaseId?: string | null;
  invoiceId?: string | null;
  recipientName?: string | null;
  evidence?: Prisma.InputJsonValue;
};

export type EmailAttachmentEvidence = {
  filename: string;
  content: Buffer;
  mimeType?: string;
  storagePath?: string | null;
};

export type ResendDeliveryEvent = {
  type: string;
  created_at?: string;
  data?: Record<string, unknown>;
};

function sha256(input: Buffer | string): string {
  return createHash("sha256").update(input).digest("hex");
}

function safeJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function stableJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(",")}]`;
  }

  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJsonStringify(record[key])}`)
    .join(",")}}`;
}

export function payloadWithIntegrityHash(event: ResendDeliveryEvent): Prisma.InputJsonValue {
  const payloadSha256 = sha256(stableJsonStringify(event));
  return safeJson({
    ...event,
    _mygestia: {
      payloadSha256,
      payloadHashAlgorithm: "sha256",
      payloadCanonicalization: "stable-json-v1",
    },
  });
}

export async function createEmailDeliveryProof(input: {
  societyId?: string | null;
  sentById?: string | null;
  entityType: string;
  entityId?: string | null;
  tenantId?: string | null;
  leaseId?: string | null;
  invoiceId?: string | null;
  recipientEmail: string;
  recipientName?: string | null;
  subject: string;
  html: string;
  providerMessageId?: string | null;
  replyTo?: string | null;
  bcc?: string[];
  attachments?: EmailAttachmentEvidence[];
  evidence?: Prisma.InputJsonValue;
  status?: "SENDING" | "SENT" | "DELIVERED" | "BOUNCED" | "COMPLAINED" | "DELIVERY_DELAYED" | "FAILED";
  errorMessage?: string | null;
}) {
  const attachment = input.attachments?.[0] ?? null;
  return prisma.emailDeliveryProof.create({
    data: {
      societyId: input.societyId ?? null,
      sentById: input.sentById ?? null,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      tenantId: input.tenantId ?? null,
      leaseId: input.leaseId ?? null,
      invoiceId: input.invoiceId ?? null,
      recipientEmail: input.recipientEmail,
      recipientName: input.recipientName ?? null,
      subject: input.subject,
      replyTo: input.replyTo ?? null,
      bcc: input.bcc?.length ? input.bcc : undefined,
      provider: "resend",
      providerMessageId: input.providerMessageId ?? null,
      status: input.status ?? "SENT",
      errorMessage: input.errorMessage ?? null,
      htmlSha256: sha256(input.html),
      htmlSnapshot: input.html,
      attachmentFileName: attachment?.filename ?? null,
      attachmentMimeType: attachment ? (attachment.mimeType ?? "application/pdf") : null,
      attachmentSha256: attachment ? sha256(attachment.content) : null,
      attachmentSizeBytes: attachment?.content.length ?? null,
      attachmentStoragePath: attachment?.storagePath ?? null,
      evidence: input.evidence,
    },
  });
}

/**
 * Rattache l'identifiant Resend à une preuve créée avant l'envoi (A230). Le
 * statut ne passe à SENT que s'il est encore SENDING : un événement immédiat
 * (livré, rejeté…) déjà appliqué n'est pas écrasé.
 */
export async function markEmailDeliveryProofSent(proofId: string, providerMessageId: string | null): Promise<void> {
  const { count } = await prisma.emailDeliveryProof.updateMany({
    where: { id: proofId, status: "SENDING" },
    data: { status: "SENT", providerMessageId, sentAt: new Date() },
  });
  if (count === 0 && providerMessageId) {
    await prisma.emailDeliveryProof.updateMany({
      where: { id: proofId, providerMessageId: null },
      data: { providerMessageId },
    });
  }
}

/** Envoi refusé par Resend (ou exception) : la preuve créée avant l'envoi passe en échec avec le motif. */
export async function markEmailDeliveryProofFailed(proofId: string, errorMessage: string): Promise<void> {
  await prisma.emailDeliveryProof.updateMany({
    where: { id: proofId, status: "SENDING" },
    data: { status: "FAILED", errorMessage },
  });
}

/**
 * Applique un événement Resend aux preuves du message (A228, A229) : transition
 * monotone et conditionnelle (`email-delivery-transitions.ts`), historique
 * systématique (une ligne par preuve et par identifiant d'événement).
 */
export async function applyResendDeliveryEvent(input: {
  providerEventId?: string | null;
  event: ResendDeliveryEvent;
}): Promise<{ matched: number; applied: number }> {
  const providerMessageId = resendMessageId(input.event);
  const date = resendEventDate(input.event);
  const transition = deliveryEventTransition(input.event.type, input.event.data);
  if (!providerMessageId || !transition) return { matched: 0, applied: 0 };

  // A230 : la preuve est créée avant l'envoi ; un événement immédiat peut
  // arriver avant que l'identifiant Resend lui soit rattaché — le tag la retrouve.
  const proofIdFromTag = resendTag(input.event, EMAIL_PROOF_TAG);
  const proofs = await prisma.emailDeliveryProof.findMany({
    where: {
      provider: "resend",
      OR: [{ providerMessageId }, ...(proofIdFromTag ? [{ id: proofIdFromTag }] : [])],
    },
    select: { id: true },
  });
  if (proofs.length === 0) return { matched: 0, applied: 0 };

  const proofIds = proofs.map((proof) => proof.id);
  if (proofIdFromTag) {
    await prisma.emailDeliveryProof.updateMany({
      where: { id: { in: proofIds }, providerMessageId: null },
      data: { providerMessageId },
    });
  }
  const { count: applied } = await prisma.emailDeliveryProof.updateMany({
    where: deliveryTransitionWhere(proofIds, transition.next, date),
    data: deliveryTransitionData(input.event.type, transition, date),
  });

  // Événement ignoré (plus ancien ou statut terminal) : son horodatage propre
  // est tout de même conservé s'il manquait (ex. livraison reçue après une plainte).
  if (transition.dateField) {
    await prisma.emailDeliveryProof.updateMany({
      where: { id: { in: proofIds }, [transition.dateField]: null },
      data: { [transition.dateField]: date },
    });
  }

  await prisma.emailDeliveryEvent.createMany({
    data: proofIds.map((proofId) => ({
      proofId,
      provider: "resend",
      providerEventId: input.providerEventId ?? null,
      eventType: input.event.type,
      occurredAt: date,
      payload: payloadWithIntegrityHash(input.event),
    })),
    skipDuplicates: true,
  });

  return { matched: proofIds.length, applied };
}
