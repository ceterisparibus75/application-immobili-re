import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { downloadSignedDocument, findEnvelopeIdByCustomField, getEnvelopeStatus } from "@/lib/docusign";
import { storageViewUrl, uploadSocietyStorageFile } from "@/lib/society-storage";
import { buildStorageFileName } from "@/lib/storage-path";
import {
  applySignatureStatusUpdate,
  mapDocuSignStatus,
  parseEventDate,
  SIGNATURE_CORRELATION_FIELD,
} from "@/lib/signature-transitions";
import type { SignatureDocumentType } from "@/generated/prisma/client";

/**
 * Archivage du PDF signé d'une demande DocuSign terminée (audit Codex A129)
 * et reprise des envois non rattachés (A127). Fonctions internes sans contrôle
 * d'accès : jamais dans un fichier « use server ».
 */

/** Au-delà, la reprise automatique s'arrête (le bouton reste disponible). */
export const SIGNED_DOCUMENT_MAX_ATTEMPTS = 5;

const CATEGORY_BY_TYPE: Record<SignatureDocumentType, string> = {
  BAIL: "bail",
  ETAT_DES_LIEUX: "etat_des_lieux",
  MANDAT: "mandat_gestion",
  AUTRE: "autre",
};

export type ArchiveSignedDocumentResult =
  | { status: "archived"; documentId: string }
  | { status: "already"; documentId: string }
  | { status: "skipped"; reason: string }
  | { status: "error"; error: string };

/** Chemin déterministe : un nouvel essai remplace le même fichier (idempotent). */
export function signedDocumentStoragePath(societyId: string, signatureRequestId: string, documentName: string): string {
  const fileName = buildStorageFileName([documentName, "signe", signatureRequestId], "pdf", "document_signe");
  return `documents/${societyId}/signatures/${fileName}`;
}

/**
 * Télécharge le PDF signé chez DocuSign, le dépose dans le stockage de la
 * société et crée le document de la GED (rattaché au bail le cas échéant).
 * Idempotent : sans effet si le document est déjà archivé ; deux exécutions
 * simultanées ne créent qu'un document (verrou de ligne sur la demande).
 */
export async function archiveSignedDocument(signatureRequestId: string): Promise<ArchiveSignedDocumentResult> {
  const request = await prisma.signatureRequest.findUnique({
    where: { id: signatureRequestId },
    select: {
      id: true,
      societyId: true,
      envelopeId: true,
      status: true,
      documentType: true,
      documentName: true,
      leaseId: true,
      signedDocumentId: true,
    },
  });
  if (!request) return { status: "skipped", reason: "Demande introuvable" };
  if (request.signedDocumentId) return { status: "already", documentId: request.signedDocumentId };
  if (request.status !== "COMPLETED") return { status: "skipped", reason: "Document pas encore signé" };
  if (!request.envelopeId) return { status: "skipped", reason: "Enveloppe non rattachée" };

  const storagePath = signedDocumentStoragePath(request.societyId, request.id, request.documentName);
  let pdf: Buffer;
  try {
    pdf = await downloadSignedDocument(request.envelopeId, "combined");
    await uploadSocietyStorageFile(storagePath, request.societyId, pdf, "application/pdf");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[archiveSignedDocument]", request.id, message);
    await prisma.signatureRequest.updateMany({
      where: { id: request.id, signedDocumentId: null },
      data: {
        signedDocumentError: message.slice(0, 500),
        signedDocumentAttempts: { increment: 1 },
      },
    });
    return { status: "error", error: message };
  }

  const lease = request.leaseId
    ? await prisma.lease.findFirst({
        where: { id: request.leaseId, societyId: request.societyId },
        select: { id: true, lotId: true, tenantId: true },
      })
    : null;

  const fileUrl = storageViewUrl(storagePath);
  const outcome = await prisma.$transaction(async (tx) => {
    // Verrou de ligne : une seule exécution crée le document.
    await tx.$queryRaw`SELECT id FROM "SignatureRequest" WHERE id = ${request.id} FOR UPDATE`;
    const current = await tx.signatureRequest.findUnique({
      where: { id: request.id },
      select: { signedDocumentId: true },
    });
    if (current?.signedDocumentId) return { created: false, documentId: current.signedDocumentId };

    const document = await tx.document.create({
      data: {
        societyId: request.societyId,
        fileName: buildStorageFileName([request.documentName, "signe"], "pdf", "document_signe"),
        fileUrl,
        fileSize: pdf.length,
        mimeType: "application/pdf",
        category: CATEGORY_BY_TYPE[request.documentType],
        description: "Document signé électroniquement (DocuSign)",
        leaseId: lease?.id ?? null,
        lotId: lease?.lotId ?? null,
        tenantId: lease?.tenantId ?? null,
        storagePath,
      },
      select: { id: true },
    });
    await tx.signatureRequest.update({
      where: { id: request.id },
      data: {
        signedDocumentId: document.id,
        signedDocumentStoragePath: storagePath,
        signedDocumentUrl: fileUrl,
        signedDocumentError: null,
      },
    });
    return { created: true, documentId: document.id };
  });

  if (!outcome.created) return { status: "already", documentId: outcome.documentId };

  await createAuditLog({
    societyId: request.societyId,
    action: "CREATE",
    entity: "Document",
    entityId: outcome.documentId,
    details: { source: "docusign", signatureRequestId: request.id, envelopeId: request.envelopeId, leaseId: lease?.id ?? null },
  });
  return { status: "archived", documentId: outcome.documentId };
}

/**
 * Rattache une demande restée sans enveloppe (CREATING bloqué ou FAILED) à
 * l'enveloppe DocuSign qui porte son identifiant de corrélation, si elle
 * existe. Retourne l'identifiant d'enveloppe rattaché, ou null.
 */
export async function reconcileUnattachedSignatureRequest(request: {
  id: string;
  createdAt: Date;
}): Promise<string | null> {
  const fromDate = new Date(request.createdAt.getTime() - 60 * 60 * 1000);
  const envelopeId = await findEnvelopeIdByCustomField(SIGNATURE_CORRELATION_FIELD, request.id, fromDate);
  if (!envelopeId) return null;
  const attached = await prisma.signatureRequest.updateMany({
    where: { id: request.id, envelopeId: null },
    data: { envelopeId },
  });
  if (attached.count === 1) {
    await applySignatureStatusUpdate(prisma, request.id, { next: "SENT" });
    const envelope = await getEnvelopeStatus(envelopeId);
    const next = mapDocuSignStatus(envelope.status);
    if (next && next !== "SENT") {
      await applySignatureStatusUpdate(prisma, request.id, {
        next,
        completedAt: parseEventDate(envelope.completedDateTime),
        declinedAt: parseEventDate(envelope.declinedDateTime),
        voidedAt: parseEventDate(envelope.voidedDateTime),
        voidReason: envelope.voidedReason ?? null,
      });
    }
  }
  return envelopeId;
}

/**
 * Reprise quotidienne (tâche lease-alerts) :
 * - PDF signés non archivés (moins de 5 essais) ;
 * - demandes restées « envoi en cours » plus de 15 minutes, ou en échec
 *   depuis moins de 30 jours, rattachées à leur enveloppe si DocuSign l'a
 *   créée malgré tout, sinon passées en échec.
 */
export async function retryPendingSignatureWork(now = new Date(), limit = 20) {
  const summary = { archived: 0, archiveErrors: 0, reattached: 0, markedFailed: 0 };

  const toArchive = await prisma.signatureRequest.findMany({
    where: {
      status: "COMPLETED",
      signedDocumentId: null,
      envelopeId: { not: null },
      signedDocumentAttempts: { lt: SIGNED_DOCUMENT_MAX_ATTEMPTS },
    },
    select: { id: true },
    orderBy: { signedDocumentAttempts: "asc" },
    take: limit,
  });
  for (const { id } of toArchive) {
    const result = await archiveSignedDocument(id);
    if (result.status === "archived") summary.archived++;
    if (result.status === "error") summary.archiveErrors++;
  }

  const staleCreating = new Date(now.getTime() - 15 * 60 * 1000);
  const failedWindow = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const unattached = await prisma.signatureRequest.findMany({
    where: {
      envelopeId: null,
      OR: [
        { status: "CREATING", createdAt: { lt: staleCreating } },
        { status: "FAILED", createdAt: { gte: failedWindow } },
      ],
    },
    select: { id: true, status: true, createdAt: true },
    take: limit,
  });
  for (const request of unattached) {
    try {
      const envelopeId = await reconcileUnattachedSignatureRequest(request);
      if (envelopeId) {
        summary.reattached++;
      } else if (request.status === "CREATING") {
        const failed = await prisma.signatureRequest.updateMany({
          where: { id: request.id, status: "CREATING", envelopeId: null },
          data: { status: "FAILED", sendError: "Envoi interrompu : aucune enveloppe DocuSign trouvée" },
        });
        summary.markedFailed += failed.count;
      }
    } catch (error) {
      console.error("[retryPendingSignatureWork] rattachement", request.id, error);
    }
  }

  return summary;
}
