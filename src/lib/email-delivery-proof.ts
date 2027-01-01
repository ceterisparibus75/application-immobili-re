import { isDocumentMail, pendingDocument } from "./invoice-mail-scope";
import { createHash } from "crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { EMAIL_PROOF_RESERVATION_SUBJECT, EMAIL_PROOF_RESERVATION_TTL_MS } from "@/lib/email-delivery-proof-filters";
import {
  deliveryEventTransition,
  deliveryTransitionData,
  deliveryTransitionWhere,
  EMAIL_PROOF_PENDING_TAG,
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

/**
 * Fournisseur des fiches d'attente (contre-audit A230) : un événement Resend
 * d'un courriel dont la preuve n'existe pas encore (création avant l'envoi en
 * échec) est conservé dans le registre existant, sur une fiche
 * `EmailDeliveryProof` sans société, au fournisseur `resend_unmatched` (jamais
 * retenue par les recherches de preuves, toutes filtrées sur la société ou sur
 * le fournisseur `resend`) ; ses événements sont rejoués sur la preuve dès sa
 * création (ou au webhook suivant du message), puis la fiche d'attente vide est
 * supprimée ; la tâche data-retention-cleanup purge celles de plus de 30 jours.
 */
export const UNMATCHED_EVENTS_PROVIDER = "resend_unmatched";
export const UNMATCHED_EVENTS_ENTITY_TYPE = "UnmatchedResendEvents";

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
  const data: Prisma.EmailDeliveryProofUncheckedCreateInput = {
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
    };
  const { societyId, invoiceId } = input;
  // Réservation courte, jamais de communication avec la messagerie sous verrou.
  const proof = input.status === "SENDING" && societyId && invoiceId && isDocumentMail(input)
    ? await prisma.$transaction(async tx => {
        const key = JSON.stringify(["document-mail", societyId, invoiceId]);
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`;
        const { status, ...scope } = pendingDocument(societyId, invoiceId);
        const duplicate = await tx.emailDeliveryProof.findFirst({
          where: { ...scope, OR: [
            { status },
            { status: { in: ["SENT", "DELIVERED"] }, recipientEmail: input.recipientEmail,
              createdAt: { gte: new Date(Date.now() - 60_000) } },
          ] },
          select: { id: true },
        });
        if (duplicate) throw new Error("Un envoi récent ou non confirmé existe déjà.");
        return tx.emailDeliveryProof.create({ data });
      }, { isolationLevel: "ReadCommitted" })
    : await prisma.emailDeliveryProof.create({ data });
  if (proof.providerMessageId) {
    // Contre-audit A230 : un événement reçu avant la création (preuve créée
    // après l'envoi) est rejoué ici ; un échec n'empêche pas la preuve d'exister.
    // L'événement reste alors conservé sur la fiche d'attente : tout webhook
    // ultérieur du même message refait le rapprochement (y compris quand il
    // trouve la preuve), et la tâche data-retention-cleanup purge les fiches
    // d'attente de plus de 30 jours (revue adverse du 16/12/2026).
    try {
      await reconcileUnmatchedResendEvents(proof.providerMessageId);
    } catch (reconcileError) {
      console.error("[email-delivery-proof] rapprochement des événements en attente impossible :", reconcileError);
    }
  }
  return proof;
}

/**
 * Complète une preuve créée pour RÉSERVER un envoi (décision A du 17/12/2026, notification
 * des révisions) avec le contenu réel du courriel, juste avant l'appel à la messagerie.
 * Écriture conditionnelle : la preuve doit être encore « en cours d'envoi », sans
 * identifiant du prestataire, à l'objet provisoire et créée il y a moins de 10 minutes
 * (relecture R15). Renvoie false sinon (rien n'est écrit, rien ne doit être envoyé).
 */
export async function fillReservedEmailDeliveryProof(
  proofId: string,
  input: {
    sentById?: string | null;
    tenantId?: string | null;
    leaseId?: string | null;
    recipientEmail: string;
    recipientName?: string | null;
    subject: string;
    html: string;
    replyTo?: string | null;
    bcc?: string[];
    attachments?: EmailAttachmentEvidence[];
    evidence?: Prisma.InputJsonValue;
  },
): Promise<boolean> {
  const attachment = input.attachments?.[0] ?? null;
  const { count } = await prisma.emailDeliveryProof.updateMany({
    // Relecture R15 : seulement une réservation encore à l'objet provisoire et de moins de
    // 10 minutes — une réservation périmée a pu être reprise par un autre envoi.
    where: {
      id: proofId,
      status: "SENDING",
      providerMessageId: null,
      subject: EMAIL_PROOF_RESERVATION_SUBJECT,
      createdAt: { gt: new Date(Date.now() - EMAIL_PROOF_RESERVATION_TTL_MS) },
    },
    data: {
      ...(input.sentById !== undefined ? { sentById: input.sentById } : {}),
      ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
      ...(input.leaseId !== undefined ? { leaseId: input.leaseId } : {}),
      recipientEmail: input.recipientEmail,
      recipientName: input.recipientName ?? null,
      subject: input.subject,
      replyTo: input.replyTo ?? null,
      bcc: input.bcc?.length ? input.bcc : undefined,
      htmlSha256: sha256(input.html),
      htmlSnapshot: input.html,
      attachmentFileName: attachment?.filename ?? null,
      attachmentMimeType: attachment ? (attachment.mimeType ?? "application/pdf") : null,
      attachmentSha256: attachment ? sha256(attachment.content) : null,
      attachmentSizeBytes: attachment?.content.length ?? null,
      attachmentStoragePath: attachment?.storagePath ?? null,
      evidence: input.evidence,
      // Date d'envoi = départ réel vers la messagerie, pas la réservation.
      sentAt: new Date(),
    },
  });
  return count === 1;
}

/**
 * Rattache l'identifiant Resend à une preuve créée avant l'envoi (A230). Le
 * statut ne passe à SENT que s'il est encore SENDING : un événement immédiat
 * (livré, rejeté…) déjà appliqué n'est pas écrasé. Renvoie le nombre de preuves que CET
 * appel a fait passer à SENT (relecture R16 : seul cet appelant classe et journalise une
 * reprise).
 */
export async function markEmailDeliveryProofSent(
  proofId: string,
  providerMessageId: string | null,
  options: { keepSentAt?: boolean } = {},
): Promise<number> {
  const { count } = await prisma.emailDeliveryProof.updateMany({
    where: { id: proofId, status: "SENDING" },
    // Relecture R16 (m1) : le motif « Issue incertaine » ne survit pas au passage à SENT ; une
    // reprise (`keepSentAt`) garde la date d'envoi d'origine.
    data: {
      status: "SENT",
      providerMessageId,
      errorMessage: null,
      ...(options.keepSentAt ? {} : { sentAt: new Date() }),
    },
  });
  if (count === 0 && providerMessageId) {
    await prisma.emailDeliveryProof.updateMany({
      where: { id: proofId, providerMessageId: null },
      data: { providerMessageId },
    });
  }
  // Nombre de preuves passées de SENDING à SENT par CET appel (0 : déjà fait par un autre).
  return count;
}

/** Envoi refusé par Resend (ou exception) : la preuve créée avant l'envoi passe en échec avec le motif. */
export async function markEmailDeliveryProofFailed(proofId: string, errorMessage: string): Promise<void> {
  await prisma.emailDeliveryProof.updateMany({
    where: { id: proofId, status: "SENDING" },
    data: { status: "FAILED", errorMessage },
  });
}

/**
 * Issue inconnue (exception sans réponse de la messagerie) : la preuve reste « en cours
 * d'envoi » avec le motif, pour qu'un événement ultérieur du webhook (envoyé, livré, rejeté)
 * puisse encore s'y appliquer (relecture R13 du 16/12/2026).
 */
export async function markEmailDeliveryProofUncertain(proofId: string, errorMessage: string): Promise<void> {
  await prisma.emailDeliveryProof.updateMany({
    where: { id: proofId, status: "SENDING" },
    data: { errorMessage },
  });
}

/** Transition et historique d'un événement Resend sur des preuves retrouvées. */
async function applyEventToProofs(input: {
  proofIds: string[];
  providerMessageId: string;
  providerEventId: string | null;
  event: ResendDeliveryEvent;
  attachMessageId: boolean;
}): Promise<number> {
  const { proofIds, providerMessageId, event } = input;
  const transition = deliveryEventTransition(event.type, event.data);
  if (!transition || proofIds.length === 0) return 0;
  const date = resendEventDate(event);

  if (input.attachMessageId) {
    await prisma.emailDeliveryProof.updateMany({
      where: { id: { in: proofIds }, providerMessageId: null },
      data: { providerMessageId },
    });
  }
  const { count: applied } = await prisma.emailDeliveryProof.updateMany({
    where: deliveryTransitionWhere(proofIds, transition.next, date),
    data: deliveryTransitionData(event.type, transition, date),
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
      providerEventId: input.providerEventId,
      eventType: event.type,
      occurredAt: date,
      payload: payloadWithIntegrityHash(event),
    })),
    skipDuplicates: true,
  });
  return applied;
}

/** Événement Resend d'origine, sans le bloc d'intégrité ajouté à la conservation. */
function storedEventPayload(payload: unknown, fallbackType: string): ResendDeliveryEvent | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const { _mygestia: _integrity, ...event } = payload as Record<string, unknown>;
  void _integrity;
  const type = typeof event.type === "string" ? event.type : fallbackType;
  return { ...(event as Omit<ResendDeliveryEvent, "type">), type };
}

/**
 * Conserve un événement sans preuve correspondante (contre-audit A230) sur la
 * fiche d'attente du message (créée au besoin), une fois par identifiant Svix.
 */
async function holdUnmatchedResendEvent(input: {
  providerMessageId: string;
  providerEventId: string | null;
  event: ResendDeliveryEvent;
}): Promise<void> {
  const existing = await prisma.emailDeliveryProof.findMany({
    where: { provider: UNMATCHED_EVENTS_PROVIDER, providerMessageId: input.providerMessageId },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 1,
  });
  const to = input.event.data?.to;
  const recipient = Array.isArray(to) ? to.find((value) => typeof value === "string") : to;
  const subject = input.event.data?.subject;
  const holderId =
    existing[0]?.id ??
    (
      await prisma.emailDeliveryProof.create({
        data: {
          societyId: null,
          entityType: UNMATCHED_EVENTS_ENTITY_TYPE,
          recipientEmail: typeof recipient === "string" ? recipient : "",
          subject: typeof subject === "string" ? subject : "Événements Resend en attente de leur preuve d'envoi",
          provider: UNMATCHED_EVENTS_PROVIDER,
          providerMessageId: input.providerMessageId,
          status: "SENDING",
        },
        select: { id: true },
      })
    ).id;
  await prisma.emailDeliveryEvent.createMany({
    data: [
      {
        proofId: holderId,
        provider: "resend",
        providerEventId: input.providerEventId,
        eventType: input.event.type,
        occurredAt: resendEventDate(input.event),
        payload: payloadWithIntegrityHash(input.event),
      },
    ],
    skipDuplicates: true,
  });
}

/**
 * Rejoue sur la preuve du message les événements conservés en attente
 * (contre-audit A230), dans l'ordre chronologique. Seuls les événements
 * effectivement lus et rejoués sont ensuite supprimés (par identifiant), puis
 * les fiches d'attente restées vides (suppression conditionnelle) : un
 * événement ajouté à la fiche par un webhook concurrent pendant le
 * rapprochement n'est plus emporté par la cascade (revue adverse du
 * 16/12/2026) ; il est rejoué par le rapprochement que ce webhook refait.
 * Sans preuve ou sans fiche d'attente : sans effet (deux requêtes indexées sur
 * `providerMessageId`). Rejouer deux fois est sans conséquence (transitions
 * monotones, historique unique par identifiant). Renvoie le nombre
 * d'événements rejoués.
 */
export async function reconcileUnmatchedResendEvents(providerMessageId: string): Promise<number> {
  const holders = await prisma.emailDeliveryProof.findMany({
    where: { provider: UNMATCHED_EVENTS_PROVIDER, providerMessageId },
    select: { id: true },
  });
  if (holders.length === 0) return 0;
  const proofs = await prisma.emailDeliveryProof.findMany({
    where: { provider: "resend", providerMessageId },
    select: { id: true },
  });
  if (proofs.length === 0) return 0;

  const holderIds = holders.map((holder) => holder.id);
  const events = await prisma.emailDeliveryEvent.findMany({
    where: { proofId: { in: holderIds } },
    orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }],
    select: { id: true, providerEventId: true, eventType: true, payload: true },
  });
  let replayed = 0;
  const consumedIds: string[] = [];
  for (const stored of events) {
    const event = storedEventPayload(stored.payload, stored.eventType);
    // Charge utile illisible : rien à rejouer, l'événement est tout de même
    // retiré pour que la fiche puisse disparaître.
    if (event) {
      await applyEventToProofs({
        proofIds: proofs.map((proof) => proof.id),
        providerMessageId,
        providerEventId: stored.providerEventId,
        event,
        attachMessageId: false,
      });
      replayed += 1;
    }
    consumedIds.push(stored.id);
  }
  if (consumedIds.length > 0) {
    await prisma.emailDeliveryEvent.deleteMany({ where: { id: { in: consumedIds } } });
  }
  await prisma.emailDeliveryProof.deleteMany({
    where: { id: { in: holderIds }, provider: UNMATCHED_EVENTS_PROVIDER, events: { none: {} } },
  });
  return replayed;
}

/**
 * Applique un événement Resend aux preuves du message (A228, A229) : transition
 * monotone et conditionnelle (`email-delivery-transitions.ts`), historique
 * systématique (une ligne par preuve et par identifiant d'événement). Sans
 * preuve correspondante, l'événement d'un courriel marqué « preuve en attente »
 * est conservé puis rapproché à la création de la preuve (contre-audit A230).
 */
export async function applyResendDeliveryEvent(input: {
  providerEventId?: string | null;
  event: ResendDeliveryEvent;
}): Promise<{ matched: number; applied: number; held?: boolean }> {
  const providerMessageId = resendMessageId(input.event);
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
  if (proofs.length === 0) {
    if (!resendTag(input.event, EMAIL_PROOF_PENDING_TAG)) return { matched: 0, applied: 0 };
    await holdUnmatchedResendEvent({
      providerMessageId,
      providerEventId: input.providerEventId ?? null,
      event: input.event,
    });
    // La preuve a pu être créée entre la recherche et la conservation : le
    // rapprochement est refait ici (l'un des deux côtés voit toujours l'autre).
    const replayed = await reconcileUnmatchedResendEvents(providerMessageId);
    // Revue adverse du 16/12/2026 : si un rapprochement concurrent a supprimé la
    // fiche juste après la conservation (cascade sur cet événement), la preuve
    // existe désormais : l'événement lui est appliqué directement (historique
    // unique par identifiant, transitions monotones : sans effet s'il l'a déjà été).
    const lateProofs = await prisma.emailDeliveryProof.findMany({
      where: { provider: "resend", providerMessageId },
      select: { id: true },
    });
    if (lateProofs.length === 0) return { matched: 0, applied: 0, held: replayed === 0 };
    const lateApplied = await applyEventToProofs({
      proofIds: lateProofs.map((proof) => proof.id),
      providerMessageId,
      providerEventId: input.providerEventId ?? null,
      event: input.event,
      attachMessageId: false,
    });
    return { matched: lateProofs.length, applied: lateApplied, held: false };
  }

  const proofIds = proofs.map((proof) => proof.id);
  const applied = await applyEventToProofs({
    proofIds,
    providerMessageId,
    providerEventId: input.providerEventId ?? null,
    event: input.event,
    attachMessageId: Boolean(proofIdFromTag),
  });
  // Revue adverse du 16/12/2026 : une fiche d'attente restée orpheline (son
  // rapprochement à la création de la preuve a échoué) est rapprochée par tout
  // webhook ultérieur du message, même quand la preuve est trouvée. Sans fiche :
  // une seule requête indexée (`providerMessageId`). Un échec n'empêche pas
  // l'événement courant d'être appliqué.
  try {
    await reconcileUnmatchedResendEvents(providerMessageId);
  } catch (reconcileError) {
    console.error("[email-delivery-proof] rapprochement des événements en attente impossible :", reconcileError);
  }
  return { matched: proofIds.length, applied };
}
