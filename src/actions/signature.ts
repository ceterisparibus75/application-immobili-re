"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { checkSignatureFeature } from "@/lib/plan-limits";
import { createAuditLog } from "@/lib/audit";
import {
  createEnvelope,
  getEmbeddedSigningUrl,
  voidEnvelope,
  getEnvelopeStatus,
} from "@/lib/docusign";
import { createSignatureRequestSchema } from "@/validations/signature";
import type { ActionResult } from "@/actions/society";
import { revalidatePath } from "next/cache";
import { randomUUID } from "crypto";
import { env } from "@/lib/env";
import {
  downloadSocietyStorageFile,
  extractSocietyStoragePath,
} from "@/lib/society-storage";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import {
  applySignatureStatusUpdate,
  mapDocuSignStatus,
  parseEventDate,
  PENDING_SIGNATURE_STATUSES,
  SIGNATURE_CORRELATION_FIELD,
} from "@/lib/signature-transitions";
import { archiveSignedDocument, reconcileUnattachedSignatureRequest } from "@/lib/signature-archive";
import type { Prisma, SignatureDocumentType } from "@/generated/prisma/client";

// ── Garde-fous ────────────────────────────────────────────────────

const DOCUMENT_NON_AUTORISE =
  "Document non autorisé : seuls les documents enregistrés dans la société peuvent être envoyés à la signature";

/**
 * N'accepte comme URL de retour (signature embarquée) qu'un chemin de
 * l'application, ou une URL absolue de même origine que l'application.
 * Retourne l'URL absolue à transmettre à DocuSign, ou null si refusée
 * (redirection ouverte vers un site tiers après signature).
 */
function resolveSameOriginReturnUrl(returnUrl: string | undefined | null): string | null {
  if (!returnUrl) return null;
  let appOrigin: string;
  try {
    appOrigin = new URL(env.AUTH_URL).origin;
  } catch {
    return null;
  }
  const value = returnUrl.trim();
  if (value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\")) {
    try {
      const url = new URL(value, appOrigin);
      return url.origin === appOrigin ? url.toString() : null;
    } catch {
      return null;
    }
  }
  try {
    const url = new URL(value);
    return url.origin === appOrigin ? url.toString() : null;
  } catch {
    return null;
  }
}

/** L'identifiant désigne-t-il un document ou un bail de la société ? */
async function isSocietyDocumentOrLease(societyId: string, id: string): Promise<boolean> {
  const [document, lease] = await Promise.all([
    prisma.document.findFirst({ where: { id, societyId }, select: { id: true } }),
    prisma.lease.findFirst({ where: { id, societyId }, select: { id: true } }),
  ]);
  return Boolean(document || lease);
}


// ── Réservation puis envoi (audit Codex A127 / A128) ──────────────

/** Une demande « envoi en cours » plus ancienne est considérée comme interrompue. */
const CREATING_STALE_MS = 15 * 60 * 1000;

type SignatureReservation =
  | { kind: "reserved"; id: string }
  | { kind: "existing"; id: string; message: string };

function existingSignatureMessage(existing: { signerName: string; createdAt: Date }): string {
  return `Une demande de signature est déjà en cours pour ce document (envoyée à ${existing.signerName} le ${existing.createdAt.toLocaleDateString("fr-FR")}) : aucune nouvelle enveloppe n'a été créée.`;
}

/**
 * Enregistre la demande au statut CREATING AVANT tout envoi à DocuSign, sous
 * verrou de ligne du bail ou du document : deux demandes simultanées pour le
 * même document ne créent qu'une enveloppe, la seconde reçoit la demande en cours.
 */
async function reserveSignatureRequest(
  data: Omit<Prisma.SignatureRequestUncheckedCreateInput, "status" | "envelopeId">
): Promise<SignatureReservation> {
  const keys = [...new Set([data.leaseId, data.documentId].filter((k): k is string => Boolean(k)))];

  return prisma.$transaction(async (tx) => {
    for (const key of keys.sort()) {
      await tx.$queryRaw`SELECT id FROM "Lease" WHERE id = ${key} AND "societyId" = ${data.societyId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${key} AND "societyId" = ${data.societyId} FOR UPDATE`;
    }

    if (keys.length > 0) {
      const existing = await tx.signatureRequest.findFirst({
        where: {
          societyId: data.societyId,
          OR: keys.flatMap((key) => [{ leaseId: key }, { documentId: key }]),
          AND: [
            {
              OR: [
                { status: { in: PENDING_SIGNATURE_STATUSES.filter((s) => s !== "CREATING") } },
                { status: "CREATING", createdAt: { gte: new Date(Date.now() - CREATING_STALE_MS) } },
              ],
            },
          ],
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, signerName: true, createdAt: true },
      });
      if (existing) return { kind: "existing", id: existing.id, message: existingSignatureMessage(existing) };
    }

    const record = await tx.signatureRequest.create({
      data: { ...data, status: "CREATING", envelopeId: null },
      select: { id: true },
    });
    return { kind: "reserved", id: record.id };
  });
}

/** Rattache l'enveloppe envoyée ; sans effet si le webhook l'a déjà rattachée. */
async function attachEnvelope(signatureRequestId: string, envelopeId: string): Promise<void> {
  await prisma.signatureRequest.updateMany({
    where: { id: signatureRequestId, envelopeId: null },
    data: { envelopeId, status: "SENT", sendError: null },
  });
}

async function markSendFailed(signatureRequestId: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await prisma.signatureRequest
    .updateMany({
      where: { id: signatureRequestId, status: "CREATING", envelopeId: null },
      data: { status: "FAILED", sendError: message.slice(0, 500) },
    })
    .catch((e: unknown) => console.error("[signature] échec non enregistré", signatureRequestId, e));
}

const SEND_FAILED_MESSAGE =
  "L'envoi à DocuSign a échoué : la demande est marquée « Échec de l'envoi ». Vous pouvez la renvoyer.";

// ── Creer une demande de signature ────────────────────────────────

export async function createSignatureRequest(
  societyId: string,
  input: unknown
): Promise<ActionResult<{ id: string; signingUrl?: string; alreadyPending?: boolean; message?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    // Verifier que le plan autorise la signature electronique
    const featureCheck = await checkSignatureFeature(societyId);
    if (!featureCheck.allowed) return { success: false, error: featureCheck.message! };

    const parsed = createSignatureRequestSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const {
      documentType, documentId, documentName, documentBase64,
      signerEmail, signerName, subject, message, embedded, returnUrl,
    } = parsed.data;

    // Le document référencé doit appartenir à la société
    if (documentId && !(await isSocietyDocumentOrLease(societyId, documentId))) {
      return { success: false, error: "Document introuvable" };
    }

    // URL de retour limitée à l'application
    const safeReturnUrl = returnUrl ? resolveSameOriginReturnUrl(returnUrl) : null;
    if (returnUrl && !safeReturnUrl) {
      return { success: false, error: "URL de retour non autorisée" };
    }

    // clientUserId unique pour la signature embarquee
    const clientUserId = embedded ? randomUUID() : undefined;

    // 1. Enregistrement local (CREATING) sous verrou du document
    const reservation = await reserveSignatureRequest({
      societyId,
      documentType,
      documentId,
      documentName,
      signerEmail,
      signerName,
      signerClientId: clientUserId,
      subject,
      message,
    });
    if (reservation.kind === "existing") {
      return { success: true, data: { id: reservation.id, alreadyPending: true, message: reservation.message } };
    }

    // 2. Envoi à DocuSign (l'enveloppe porte l'identifiant local)
    let envelopeId: string;
    try {
      envelopeId = await createEnvelope({
        subject: subject ?? `Signature requise : ${documentName}`,
        message,
        documents: [{ contentBase64: documentBase64, name: documentName }],
        signers: [{ email: signerEmail, name: signerName, clientUserId }],
        customFields: { [SIGNATURE_CORRELATION_FIELD]: reservation.id },
      });
    } catch (error) {
      console.error("[createSignatureRequest] envoi DocuSign", error);
      await markSendFailed(reservation.id, error);
      revalidatePath("/baux");
      return { success: false, error: SEND_FAILED_MESSAGE };
    }

    // 3. Rattachement de l'enveloppe
    await attachEnvelope(reservation.id, envelopeId);
    const record = { id: reservation.id };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "SignatureRequest",
      entityId: record.id,
      details: { envelopeId, documentType, signerEmail },
    });

    revalidatePath("/baux");
    revalidatePath("/documents");
    revalidateSocietyAnalytics(societyId);

    // Generer l'URL de signature embarquee si demande
    if (embedded && clientUserId && safeReturnUrl) {
      const signingUrl = await getEmbeddedSigningUrl(
        envelopeId,
        { email: signerEmail, name: signerName, clientUserId },
        safeReturnUrl
      );
      return { success: true, data: { id: record.id, signingUrl } };
    }

    return { success: true, data: { id: record.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createSignatureRequest]", error);
    return { success: false, error: "Erreur lors de la création de la demande de signature" };
  }
}


// ── Creer une demande depuis une URL de document ──────────────────

export async function createSignatureRequestFromUrl(
  societyId: string,
  input: {
    documentUrl: string;
    documentName: string;
    documentType: "BAIL" | "ETAT_DES_LIEUX" | "MANDAT" | "AUTRE";
    documentId?: string;
    leaseId?: string;
    signerEmail: string;
    signerName: string;
    subject?: string;
    message?: string;
  }
): Promise<ActionResult<{ id: string; alreadyPending?: boolean; message?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    // Verifier que le plan autorise la signature electronique
    const featureCheck = await checkSignatureFeature(societyId);
    if (!featureCheck.allowed) return { success: false, error: featureCheck.message! };

    // Bail et document référencés : uniquement ceux de la société
    let lease: { id: string; leaseFileStoragePath: string | null } | null = null;
    if (input.leaseId) {
      lease = await prisma.lease.findFirst({
        where: { id: input.leaseId, societyId },
        select: { id: true, leaseFileStoragePath: true },
      });
      if (!lease) return { success: false, error: "Bail introuvable" };
    }
    let document: { id: string; storagePath: string | null } | null = null;
    if (input.documentId && input.documentId !== input.leaseId) {
      document = await prisma.document.findFirst({
        where: { id: input.documentId, societyId },
        select: { id: true, storagePath: true },
      });
      if (!document) return { success: false, error: "Document introuvable" };
    }

    // Le serveur ne récupère JAMAIS une URL fournie par le client (SSRF) :
    // seul un fichier du stockage de la société est lu, via le client
    // Supabase serveur. L'URL transmise n'est qu'un moyen de désigner ce
    // fichier (chemin, /api/storage/view?path=…, URL Supabase du projet).
    let storagePath: string | null = null;
    if (input.documentUrl?.trim()) {
      storagePath = extractSocietyStoragePath(input.documentUrl, societyId);
      if (!storagePath) return { success: false, error: DOCUMENT_NON_AUTORISE };
    } else {
      const fallback = document?.storagePath ?? lease?.leaseFileStoragePath ?? null;
      storagePath = fallback ? extractSocietyStoragePath(fallback, societyId) : null;
      if (!storagePath) return { success: false, error: DOCUMENT_NON_AUTORISE };
    }

    const file = await downloadSocietyStorageFile(storagePath, societyId);
    if (!file)
      return { success: false, error: "Impossible de recuperer le document" };

    const documentBase64 = file.buffer.toString("base64");

    // 1. Enregistrement local (CREATING) sous verrou du bail / document
    const reservation = await reserveSignatureRequest({
      societyId,
      documentType: input.documentType as SignatureDocumentType,
      documentId: input.documentId,
      leaseId: input.leaseId ?? null,
      documentName: input.documentName,
      signerEmail: input.signerEmail,
      signerName: input.signerName,
      subject: input.subject,
      message: input.message,
    });
    if (reservation.kind === "existing") {
      return { success: true, data: { id: reservation.id, alreadyPending: true, message: reservation.message } };
    }

    // 2. Envoi à DocuSign (l'enveloppe porte l'identifiant local)
    let envelopeId: string;
    try {
      envelopeId = await createEnvelope({
        subject: input.subject ?? `Signature requise : ${input.documentName}`,
        message: input.message,
        documents: [{ contentBase64: documentBase64, name: input.documentName }],
        signers: [{ email: input.signerEmail, name: input.signerName }],
        customFields: { [SIGNATURE_CORRELATION_FIELD]: reservation.id },
      });
    } catch (error) {
      console.error("[createSignatureRequestFromUrl] envoi DocuSign", error);
      await markSendFailed(reservation.id, error);
      revalidatePath("/baux");
      if (input.leaseId) revalidatePath(`/baux/${input.leaseId}`);
      return { success: false, error: SEND_FAILED_MESSAGE };
    }

    // 3. Rattachement de l'enveloppe
    await attachEnvelope(reservation.id, envelopeId);
    const record = { id: reservation.id };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "SignatureRequest",
      entityId: record.id,
      details: { envelopeId, documentType: input.documentType, signerEmail: input.signerEmail, leaseId: input.leaseId },
    });

    revalidatePath("/baux");
    revalidateSocietyAnalytics(societyId);
    if (input.leaseId) revalidatePath(`/baux/${input.leaseId}`);
    revalidatePath("/documents");

    return { success: true, data: { id: record.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createSignatureRequestFromUrl]", error);
    return { success: false, error: "Erreur lors de la création de la demande de signature" };
  }
}

// ── Lister les demandes d'une societe ────────────────────────────

export async function getSignatureRequests(
  societyId: string,
  filters?: { documentType?: string; status?: string }
) {
  const context = await getOptionalSocietyActionContext(societyId);
  if (!context) return null;

  return prisma.signatureRequest.findMany({
    where: {
      societyId,
      ...(filters?.documentType ? { documentType: filters.documentType as import("@/generated/prisma/client").SignatureDocumentType } : {}),
      ...(filters?.status ? { status: filters.status as import("@/generated/prisma/client").SignatureStatus } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
}

// ── Obtenir l'URL de signature embarquee pour une demande existante ─

export async function getEmbeddedSigningUrlForRequest(
  societyId: string,
  signatureRequestId: string,
  returnUrl: string
): Promise<ActionResult<{ signingUrl: string }>> {
  try {
    await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const safeReturnUrl = resolveSameOriginReturnUrl(returnUrl);
    if (!safeReturnUrl) return { success: false, error: "URL de retour non autorisée" };

    const record = await prisma.signatureRequest.findFirst({
      where: { id: signatureRequestId, societyId },
    });

    if (!record) return { success: false, error: "Demande introuvable" };
    if (!record.signerClientId)
      return { success: false, error: "Signature embarquee non disponible pour cette demande" };
    if (record.status === "COMPLETED")
      return { success: false, error: "Ce document a deja ete signe" };
    if (!record.envelopeId || record.status === "CREATING" || record.status === "FAILED")
      return { success: false, error: "La demande n'a pas encore été transmise à DocuSign" };

    const signingUrl = await getEmbeddedSigningUrl(
      record.envelopeId,
      { email: record.signerEmail, name: record.signerName, clientUserId: record.signerClientId },
      safeReturnUrl
    );

    return { success: true, data: { signingUrl } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getEmbeddedSigningUrl]", error);
    return { success: false, error: "Impossible d'obtenir l'URL de signature" };
  }
}

// ── Annuler une demande de signature ─────────────────────────────

export async function cancelSignatureRequest(
  societyId: string,
  signatureRequestId: string,
  reason: string = "Annulee par le gestionnaire"
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const record = await prisma.signatureRequest.findFirst({
      where: { id: signatureRequestId, societyId },
    });

    if (!record) return { success: false, error: "Demande introuvable" };
    if (["COMPLETED", "DECLINED", "VOIDED", "FAILED"].includes(record.status))
      return { success: false, error: "Cette demande ne peut plus etre annulee" };
    if (!record.envelopeId)
      return { success: false, error: "Envoi en cours : réessayez dans un instant" };

    await voidEnvelope(record.envelopeId, reason);

    // Conditionnelle : une signature reçue entre-temps n'est pas écrasée.
    await applySignatureStatusUpdate(prisma, record.id, {
      next: "VOIDED",
      voidedAt: new Date(),
      voidReason: reason,
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SignatureRequest",
      entityId: record.id,
      details: { action: "voided", reason },
    });

    revalidatePath("/baux");
    revalidatePath("/documents");
    revalidateSocietyAnalytics(societyId);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[cancelSignatureRequest]", error);
    return { success: false, error: "Erreur lors de l'annulation" };
  }
}

// ── Synchroniser le statut depuis DocuSign ────────────────────────

export async function syncSignatureStatus(
  societyId: string,
  signatureRequestId: string
): Promise<ActionResult<{ status: string }>> {
  try {
    await requireSocietyActionContext(societyId);

    const record = await prisma.signatureRequest.findFirst({
      where: { id: signatureRequestId, societyId },
    });
    if (!record) return { success: false, error: "Demande introuvable" };

    let envelopeId = record.envelopeId;
    if (!envelopeId) {
      // Envoi interrompu : l'enveloppe a peut-être été créée malgré tout.
      envelopeId = await reconcileUnattachedSignatureRequest(record);
      if (!envelopeId) return { success: true, data: { status: record.status } };
    }

    const envelope = await getEnvelopeStatus(envelopeId);
    const next = mapDocuSignStatus(envelope.status);
    if (!next) {
      // Statut inconnu : rien ne change.
      console.warn("[syncSignatureStatus] statut DocuSign inconnu", envelope.status);
    } else {
      await applySignatureStatusUpdate(prisma, record.id, {
        next,
        completedAt: parseEventDate(envelope.completedDateTime),
        declinedAt: parseEventDate(envelope.declinedDateTime),
        voidedAt: parseEventDate(envelope.voidedDateTime),
        voidReason: envelope.voidedReason ?? null,
      });
    }

    const updated = await prisma.signatureRequest.findUnique({
      where: { id: record.id },
      select: { status: true, signedDocumentId: true },
    });
    const newStatus = updated?.status ?? record.status;
    if (newStatus === "COMPLETED" && !updated?.signedDocumentId) {
      await archiveSignedDocument(record.id);
    }

    return { success: true, data: { status: newStatus } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[syncSignatureStatus]", error);
    return { success: false, error: "Erreur lors de la synchronisation" };
  }
}

// ── Récupérer le document signé (reprise manuelle de l'archivage) ──

export async function retrieveSignedDocument(
  societyId: string,
  signatureRequestId: string
): Promise<ActionResult<{ documentId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const record = await prisma.signatureRequest.findFirst({
      where: { id: signatureRequestId, societyId },
      select: { id: true, status: true, leaseId: true },
    });
    if (!record) return { success: false, error: "Demande introuvable" };
    if (record.status !== "COMPLETED")
      return { success: false, error: "Le document n'est pas encore signé" };

    const result = await archiveSignedDocument(record.id);
    if (result.status === "error")
      return { success: false, error: "Récupération impossible pour le moment auprès de DocuSign. Réessayez plus tard." };
    if (result.status === "skipped") return { success: false, error: result.reason };

    if (result.status === "archived") {
      await createAuditLog({
        societyId,
        userId: context.userId,
        action: "UPDATE",
        entity: "SignatureRequest",
        entityId: record.id,
        details: { action: "retrieve_signed_document", documentId: result.documentId },
      });
    }

    revalidatePath("/documents");
    if (record.leaseId) revalidatePath(`/baux/${record.leaseId}`);
    return { success: true, data: { documentId: result.documentId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[retrieveSignedDocument]", error);
    return { success: false, error: "Erreur lors de la récupération du document signé" };
  }
}
