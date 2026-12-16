import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { notifyRecipientsOnce } from "@/lib/notifications-internal";
import { reportError } from "@/lib/non-blocking-log";
import { downloadSignedDocument, findEnvelopeIdByCustomField, getEnvelopeStatus } from "@/lib/docusign";
import { storageViewUrl, uploadSocietyStorageFile } from "@/lib/society-storage";
import { buildStorageFileName } from "@/lib/storage-path";
import {
  applySignatureStatusUpdate,
  attachEnvelopeAsSent,
  mapDocuSignStatus,
  parseEventDate,
  repairAttachedUnsentRequests,
  SIGNATURE_CORRELATION_FIELD,
  SIGNATURE_STATUS_CHECK_MAX_FAILURES,
} from "@/lib/signature-transitions";
import type { SignatureDocumentType, SignatureStatus } from "@/generated/prisma/client";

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
      tenantId: true,
      createdAt: true,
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
  const holder = await resolveSignedDocumentTenant(request, lease);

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
        description: holder.toClassify
          ? `Document signé électroniquement (DocuSign) — à classer : ${TO_CLASSIFY_REASON_TEXT[holder.toClassify]}`
          : "Document signé électroniquement (DocuSign)",
        leaseId: lease?.id ?? null,
        lotId: lease?.lotId ?? null,
        tenantId: holder.tenantId,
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
    details: {
      source: "docusign",
      signatureRequestId: request.id,
      envelopeId: request.envelopeId,
      leaseId: lease?.id ?? null,
      tenantId: holder.tenantId,
      ...(holder.toClassify ? { toClassify: holder.toClassify } : {}),
    },
  });
  if (holder.toClassify && lease) {
    // « À classer » signalé aux gestionnaires (décision du 16/12/2026), une seule
    // fois par document ; un échec n'empêche pas l'archivage.
    try {
      const managers = await prisma.userSociety.findMany({
        where: { societyId: request.societyId, role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] } },
        select: { userId: true },
      });
      await notifyRecipientsOnce({
        societyId: request.societyId,
        userIds: managers.map((m) => m.userId),
        type: "DOCUMENT_SIGNED",
        title: "Document signé à classer",
        message: `« ${request.documentName} » signé électroniquement : ${TO_CLASSIFY_REASON_TEXT[holder.toClassify]}.`,
        link: `/baux/${lease.id}?documentSigne=${outcome.documentId}`,
        since: new Date(0),
      });
    } catch (error) {
      reportError("signature.archive.a-classer", error, { signatureRequestId: request.id });
    }
  }
  return { status: "archived", documentId: outcome.documentId };
}

/** Motif d'un PDF signé archivé sans locataire, « à classer » (décision du 16/12/2026). */
export type SignedDocumentToClassifyReason = "SENT_BEFORE_TENANT_FREEZE" | "LEASE_TRANSFERRED";

export const TO_CLASSIFY_REASON_TEXT: Record<SignedDocumentToClassifyReason, string> = {
  SENT_BEFORE_TENANT_FREEZE: "envoyé avant le figement du titulaire, à rattacher manuellement au locataire",
  LEASE_TRANSFERRED: "le bail a été transféré à un autre locataire depuis l'envoi, à rattacher manuellement au locataire",
};

/**
 * Locataire auquel rattacher le PDF signé (audit A434, décision du 16/12/2026).
 *
 * - Demande antérieure au figement du titulaire (`tenantId` nul sur une
 *   demande de bail) : TOUJOURS « à classer » — pièce rattachée au bail et au
 *   lot sans locataire, motif « envoyé avant le figement du titulaire, à
 *   rattacher manuellement » ; aucune déduction depuis l'historique (elle
 *   produisait le faux motif « le titulaire a changé »).
 * - Demande au titulaire figé : classée à son nom, avec un seul cas de
 *   non-rattachement, le vrai transfert du bail après l'envoi
 *   (`hasTenantChangeSince`) → « à classer », motif « transféré ». Locataire
 *   supprimé depuis : sans rattachement nominatif (contrainte de clé).
 */
async function resolveSignedDocumentTenant(
  request: { societyId: string; tenantId: string | null; createdAt: Date },
  lease: { id: string; tenantId: string | null } | null
): Promise<{ tenantId: string | null; toClassify: SignedDocumentToClassifyReason | null }> {
  if (!request.tenantId) {
    return lease
      ? { tenantId: null, toClassify: "SENT_BEFORE_TENANT_FREEZE" }
      : { tenantId: null, toClassify: null };
  }
  if (lease) {
    const history = await prisma.leaseTenantHistory.findMany({
      where: { leaseId: lease.id, societyId: request.societyId },
      select: { tenantId: true, startDate: true, createdAt: true, transferType: true },
      orderBy: [{ startDate: "asc" }, { createdAt: "asc" }],
    });
    if (hasTenantChangeSince(history, request.createdAt)) return { tenantId: null, toClassify: "LEASE_TRANSFERRED" };
  }
  const tenant = await prisma.tenant.findFirst({
    where: { id: request.tenantId, societyId: request.societyId },
    select: { id: true },
  });
  return { tenantId: tenant?.id ?? null, toClassify: null };
}

export type LeaseTenantHistoryLine = {
  tenantId: string;
  startDate: Date;
  createdAt: Date;
  transferType: string | null;
};

/**
 * Vrai si l'historique des titulaires d'un bail montre un vrai changement de
 * titulaire enregistré (`createdAt`) ou prenant effet (`startDate`) à partir
 * de `since` (date d'envoi de la demande).
 *
 * Seuls comptent les transferts : ligne portant un type de transfert
 * (`transferLeaseTenant` le renseigne toujours) ou titulaire différent du
 * titulaire d'origine (première ligne par date de début). La ligne initiale
 * écrite à la création du bail (`lease-creation.ts`, `startDate` = début du
 * bail, éventuellement futur), celle reconstituée pour l'ancien titulaire lors
 * d'un premier transfert et les fins de ligne posées par une sortie
 * (`endDate`) ne sont jamais un changement : un bail commençant le 01/01/2027,
 * envoyé à la signature le 10/12/2026, n'a pas changé de titulaire.
 * Même règle dans la requête de contrôle de
 * scripts/20261216_signature_titulaire_fige.sql. Ne sert qu'aux demandes au
 * titulaire figé (décision du 16/12/2026).
 */
export function hasTenantChangeSince(history: LeaseTenantHistoryLine[], since: Date): boolean {
  if (history.length === 0) return false;
  const ordered = [...history].sort(
    (a, b) => a.startDate.getTime() - b.startDate.getTime() || a.createdAt.getTime() - b.createdAt.getTime()
  );
  const originalTenantId = ordered[0].tenantId;
  return ordered.some(
    (line) =>
      (line.transferType !== null || line.tenantId !== originalTenantId) &&
      (line.createdAt >= since || line.startDate >= since)
  );
}

/** Motif d'échec d'une demande sans enveloppe retrouvée chez DocuSign. */
export const SEND_NOT_FOUND_ERROR = "Envoi interrompu : aucune enveloppe DocuSign trouvée";

/** Délai au-delà duquel une demande « envoi en cours » est considérée comme interrompue. */
export const CREATING_STALE_MS = 15 * 60 * 1000;

/**
 * Passe en échec une demande restée « envoi en cours » (sans enveloppe) dont
 * la recherche chez DocuSign n'a rien trouvé. Conditionnelle : sans effet si
 * l'enveloppe a été rattachée entre-temps. Retourne true si la ligne a changé.
 */
export async function failUnfoundCreatingRequest(signatureRequestId: string): Promise<boolean> {
  const failed = await prisma.signatureRequest.updateMany({
    where: { id: signatureRequestId, status: "CREATING", envelopeId: null },
    data: { status: "FAILED", sendError: SEND_NOT_FOUND_ERROR },
  });
  return failed.count === 1;
}

/**
 * Une demande envoyée sans évolution depuis ce délai est relue chez DocuSign
 * par la reprise quotidienne (A435). Inférieur à 24 h : une tâche quotidienne
 * qui s'exécute quelques secondes plus tôt que la veille relit quand même.
 */
export const SIGNATURE_STALE_SYNC_MS = 20 * 60 * 60 * 1000;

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
  // A557 : enveloppe, SENT et effacement de l'erreur en une seule écriture.
  if (await attachEnvelopeAsSent(prisma, request.id, envelopeId)) {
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

export { SIGNATURE_STATUS_CHECK_MAX_FAILURES };

/**
 * Délai avant la prochaine vérification automatique après `failures` échecs
 * consécutifs (A558) : 20 h, 40 h, 80 h, 160 h puis 320 h (recul exponentiel).
 */
export function signatureStatusCheckDelayMs(failures: number): number {
  return SIGNATURE_STALE_SYNC_MS * 2 ** Math.max(0, failures - 1);
}

/** Remise à zéro du suivi des échecs de lecture (vérification réussie, A558). */
export const SIGNATURE_STATUS_CHECK_RESET = { statusCheckFailures: 0, statusCheckNextAt: null } as const;

/**
 * A558 : enregistre un échec de lecture du statut chez DocuSign. Chaque
 * tentative date la demande (`updatedAt`) : elle passe derrière les autres au
 * passage suivant. La prochaine vérification est différée (recul
 * exponentiel) ; au bout de SIGNATURE_STATUS_CHECK_MAX_FAILURES échecs, la
 * vérification automatique s'arrête et les gestionnaires sont prévenus une
 * fois (le bouton « Vérifier auprès de DocuSign » reste disponible et relance
 * le suivi). Retourne true si la vérification vient d'être abandonnée.
 */
async function recordStatusCheckFailure(
  request: { id: string; societyId: string; status: string; documentName: string; leaseId: string | null; statusCheckFailures: number },
  now: Date
): Promise<boolean> {
  const failures = request.statusCheckFailures + 1;
  const abandoned = failures >= SIGNATURE_STATUS_CHECK_MAX_FAILURES;
  const written = await prisma.signatureRequest.updateMany({
    where: { id: request.id, status: request.status as SignatureStatus, statusCheckFailures: request.statusCheckFailures },
    data: {
      updatedAt: now,
      statusCheckFailures: failures,
      statusCheckNextAt: abandoned ? null : new Date(now.getTime() + signatureStatusCheckDelayMs(failures)),
    },
  });
  if (!abandoned || written.count !== 1) return false;
  reportError("signature.verification.abandonnee", new Error("Vérification DocuSign interrompue"), {
    signatureRequestId: request.id,
    failures,
  });
  try {
    const managers = await prisma.userSociety.findMany({
      where: { societyId: request.societyId, role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] } },
      select: { userId: true },
    });
    await notifyRecipientsOnce({
      societyId: request.societyId,
      userIds: managers.map((m) => m.userId),
      type: "DOCUMENT_SIGNED",
      title: "Vérification DocuSign interrompue",
      message: `L'état de « ${request.documentName} » n'a pas pu être lu chez DocuSign après ${failures} essais : la vérification automatique est arrêtée. Utilisez « Vérifier auprès de DocuSign ».`,
      link: request.leaseId ? `/baux/${request.leaseId}` : "/documents",
      since: new Date(0),
    });
  } catch (error) {
    reportError("signature.verification.abandonnee.notification", error, { signatureRequestId: request.id });
  }
  return true;
}

/**
 * Reprise quotidienne (tâche lease-alerts) :
 * - PDF signés non archivés (moins de 5 essais) ;
 * - demandes « envoi en cours » ou « échec » déjà dotées d'une enveloppe
 *   (rattachement interrompu de l'ancien code) remises « envoyées » (A557) ;
 * - demandes restées « envoi en cours » plus de 15 minutes, ou en échec
 *   depuis moins de 30 jours, rattachées à leur enveloppe si DocuSign l'a
 *   créée malgré tout, sinon passées en échec ;
 * - demandes envoyées sans évolution depuis 20 h, relues chez DocuSign (A435),
 *   avec recul exponentiel et abandon signalé des lectures en échec (A558).
 */
export async function retryPendingSignatureWork(now = new Date(), limit = 20) {
  const summary = {
    archived: 0,
    archiveErrors: 0,
    reattached: 0,
    markedFailed: 0,
    statusChecked: 0,
    statusUpdated: 0,
    statusErrors: 0,
    statusAbandoned: 0,
    repaired: 0,
  };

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

  // A557 : demandes incohérentes (enveloppe rattachée, statut resté CREATING
  // ou FAILED) remises en cours avant toute recherche.
  try {
    summary.repaired = await repairAttachedUnsentRequests(prisma);
  } catch (error) {
    console.error("[retryPendingSignatureWork] demandes incohérentes", error);
  }

  const staleCreating = new Date(now.getTime() - CREATING_STALE_MS);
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
        if (await failUnfoundCreatingRequest(request.id)) summary.markedFailed++;
      }
    } catch (error) {
      console.error("[retryPendingSignatureWork] rattachement", request.id, error);
    }
  }

  // A435 : notification finale perdue. Les demandes envoyées (SENT ou
  // DELIVERED) sans évolution depuis 20 h sont relues chez DocuSign, les plus
  // anciennement vérifiées d'abord ; transitions conditionnelles habituelles,
  // archivage si la signature est terminée. Toute tentative, réussie ou non,
  // date la demande (`updatedAt`) pour laisser la place aux suivantes.
  // A558 : une lecture en échec diffère la prochaine vérification de cette
  // demande (`statusCheckNextAt`, recul exponentiel) et l'abandonne au bout de
  // SIGNATURE_STATUS_CHECK_MAX_FAILURES échecs : vingt enveloppes illisibles
  // ne bloquent plus les suivantes.
  const staleSent = new Date(now.getTime() - SIGNATURE_STALE_SYNC_MS);
  const stalePending = await prisma.signatureRequest.findMany({
    where: {
      status: { in: ["SENT", "DELIVERED"] },
      envelopeId: { not: null },
      updatedAt: { lt: staleSent },
      statusCheckFailures: { lt: SIGNATURE_STATUS_CHECK_MAX_FAILURES },
      OR: [{ statusCheckNextAt: null }, { statusCheckNextAt: { lte: now } }],
    },
    select: {
      id: true,
      societyId: true,
      status: true,
      envelopeId: true,
      documentName: true,
      leaseId: true,
      statusCheckFailures: true,
    },
    orderBy: { updatedAt: "asc" },
    take: limit,
  });
  for (const request of Array.isArray(stalePending) ? stalePending : []) {
    if (!request.envelopeId) continue;
    let envelope: Awaited<ReturnType<typeof getEnvelopeStatus>>;
    try {
      envelope = await getEnvelopeStatus(request.envelopeId);
    } catch (error) {
      summary.statusErrors++;
      console.error("[retryPendingSignatureWork] lecture du statut", request.id, error);
      try {
        if (await recordStatusCheckFailure(request, now)) summary.statusAbandoned++;
      } catch (recordError) {
        console.error("[retryPendingSignatureWork] échec de lecture non enregistré", request.id, recordError);
      }
      continue;
    }
    try {
      summary.statusChecked++;
      const next = mapDocuSignStatus(envelope.status);
      const changed = next
        ? await applySignatureStatusUpdate(prisma, request.id, {
            next,
            completedAt: parseEventDate(envelope.completedDateTime),
            declinedAt: parseEventDate(envelope.declinedDateTime),
            voidedAt: parseEventDate(envelope.voidedDateTime),
            voidReason: envelope.voidedReason ?? null,
          })
        : false;
      if (changed) {
        summary.statusUpdated++;
        if (request.statusCheckFailures > 0) {
          await prisma.signatureRequest.updateMany({ where: { id: request.id }, data: { ...SIGNATURE_STATUS_CHECK_RESET } });
        }
        if (next === "COMPLETED") {
          const archived = await archiveSignedDocument(request.id);
          if (archived.status === "archived") summary.archived++;
          if (archived.status === "error") summary.archiveErrors++;
        }
      } else {
        await prisma.signatureRequest.updateMany({
          where: { id: request.id, status: request.status },
          data: { updatedAt: now, ...SIGNATURE_STATUS_CHECK_RESET },
        });
      }
    } catch (error) {
      summary.statusErrors++;
      console.error("[retryPendingSignatureWork] mise à jour du statut", request.id, error);
    }
  }

  return summary;
}
