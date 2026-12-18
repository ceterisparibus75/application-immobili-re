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
  ATTACHED_UNSENT_WHERE,
  SIGNATURE_CORRELATION_FIELD,
  SIGNATURE_STATUS_CHECK_MAX_FAILURES,
  SIGNATURE_STATUS_CHECK_RESET,
} from "@/lib/signature-transitions";
import {
  classifyEnvelopeReadError,
  docuSignFailureNature,
  docuSignOutageLabel,
  isDocuSignConnectionFailure,
  isDocuSignSearchRefusal,
  isDocuSignUnavailableError,
  type EnvelopeReadErrorKind,
} from "@/lib/docusign-errors";
import { signatureRequestLink, type SignatureLinkReason } from "@/lib/signature-notification";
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
  | { status: "error"; error: string; docuSignError?: unknown };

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
  // Relecture R19 : seule une erreur du téléchargement chez DocuSign (pas du
  // dépôt dans le stockage) peut arrêter les appels DocuSign de la reprise.
  let downloaded = false;
  try {
    pdf = await downloadSignedDocument(request.envelopeId, "combined");
    downloaded = true;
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
    return { status: "error", error: message, ...(downloaded ? {} : { docuSignError: error }) };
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
    data: { status: "FAILED", sendError: SEND_NOT_FOUND_ERROR, statusUnavailableSince: null },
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

export { SIGNATURE_STATUS_CHECK_MAX_FAILURES, SIGNATURE_STATUS_CHECK_RESET };

/**
 * Délai avant la prochaine vérification automatique après `failures` échecs
 * consécutifs (A558) : 20 h, 40 h, 80 h, 160 h puis 320 h (recul exponentiel).
 * Avec la reprise quotidienne : le lendemain, puis environ 2, 4, 7 et 14 jours
 * plus tard ; abandon vers le 29ᵉ jour après le premier échec.
 */
export function signatureStatusCheckDelayMs(failures: number): number {
  return SIGNATURE_STALE_SYNC_MS * 2 ** Math.max(0, failures - 1);
}

/** Motif d'une demande débloquée parce que son enveloppe n'existe pas chez DocuSign. */
export const ENVELOPE_NOT_FOUND_ERROR =
  "Enveloppe introuvable chez DocuSign (confirmé par deux lectures) : demande débloquée, le document peut être renvoyé";

/** Demande dont l'enveloppe est relue chez DocuSign. */
export type SignatureEnvelopeCheckRequest = {
  id: string;
  societyId: string;
  status: SignatureStatus;
  envelopeId: string;
  documentName: string;
  leaseId: string | null;
  statusCheckFailures: number;
  /** Début de la panne générale en cours pour cette demande (décision du 17/12/2026). */
  statusUnavailableSince?: Date | null;
};

/**
 * Résultat d'une relecture d'enveloppe (décision du 16/12/2026) :
 * - `read` : statut lu et appliqué s'il fait avancer la demande (`changed`) ;
 * - `released` : enveloppe introuvable confirmée, demande passée FAILED ;
 * - `unavailable` : panne générale (401, 408, 429, 5xx, réseau), rien
 *   n'est compté, la demande reste telle quelle (nouvel essai au passage
 *   suivant) ;
 * - `envelope_error` : autre refus propre à l'enveloppe, compté dans le recul
 *   exponentiel si demandé (`abandoned` = vérification automatique arrêtée).
 */
export type SignatureEnvelopeCheck =
  | { kind: "read"; next: SignatureStatus | null; changed: boolean }
  | { kind: "released" }
  | { kind: "unavailable"; error: unknown; since: Date }
  | { kind: "envelope_error"; error: unknown; abandoned: boolean };

type EnvelopeRead =
  | { kind: "read"; envelope: Awaited<ReturnType<typeof getEnvelopeStatus>> }
  | { kind: EnvelopeReadErrorKind; error: unknown };

async function readEnvelopeOnce(envelopeId: string): Promise<EnvelopeRead> {
  try {
    return { kind: "read", envelope: await getEnvelopeStatus(envelopeId) };
  } catch (error) {
    return { kind: classifyEnvelopeReadError(error), error };
  }
}

/**
 * Lecture d'une enveloppe avec confirmation de l'absence : une réponse
 * « introuvable » est suivie d'une seconde lecture immédiate ; seule une
 * seconde réponse « introuvable » confirme. Toute autre issue de la seconde
 * lecture l'emporte (une erreur générale n'est jamais « introuvable »).
 */
async function readEnvelopeConfirmingAbsence(envelopeId: string): Promise<EnvelopeRead> {
  const first = await readEnvelopeOnce(envelopeId);
  return first.kind === "not_found" ? readEnvelopeOnce(envelopeId) : first;
}

/**
 * Enveloppe introuvable confirmée (décision du 16/12/2026, « déblocage
 * automatique ») : la demande passe FAILED, l'enveloppe est détachée (motif
 * ENVELOPE_NOT_FOUND_ERROR) et le renvoi redevient possible. Écriture
 * conditionnelle (même enveloppe, statut non terminal). Journal (audit,
 * reportError) et notification aux gestionnaires, propre à la demande. Si
 * l'enveloppe existait malgré tout, le webhook ou la recherche par référence
 * de corrélation (demandes en échec de moins de 30 jours) la rattache de
 * nouveau. Retourne true si la demande a été débloquée.
 */
async function releaseMissingEnvelope(request: SignatureEnvelopeCheckRequest, now: Date): Promise<boolean> {
  const written = await prisma.signatureRequest.updateMany({
    where: {
      id: request.id,
      envelopeId: request.envelopeId,
      status: { in: ["CREATING", "FAILED", "SENT", "DELIVERED"] },
    },
    data: {
      status: "FAILED",
      envelopeId: null,
      sendError: ENVELOPE_NOT_FOUND_ERROR,
      updatedAt: now,
      ...SIGNATURE_STATUS_CHECK_RESET,
    },
  });
  if (written.count !== 1) return false;
  reportError("signature.enveloppe.introuvable", new Error("Enveloppe introuvable chez DocuSign"), {
    signatureRequestId: request.id,
    envelopeId: request.envelopeId,
  });
  try {
    await createAuditLog({
      societyId: request.societyId,
      userId: undefined,
      action: "UPDATE",
      entity: "SignatureRequest",
      entityId: request.id,
      details: {
        envelopeId: request.envelopeId,
        previousStatus: request.status,
        status: "FAILED",
        reason: "enveloppe introuvable chez DocuSign, confirmée par deux lectures : demande débloquée",
      },
    });
  } catch (error) {
    reportError("signature.enveloppe.introuvable.journal", error, { signatureRequestId: request.id });
  }
  await notifySignatureManagers(request, {
    title: "Enveloppe DocuSign introuvable",
    message: `L'enveloppe DocuSign de « ${request.documentName} » n'existe pas chez DocuSign : la demande est passée en échec et le document peut être renvoyé à la signature.`,
    errorKey: "signature.enveloppe.introuvable.notification",
    // Clé distincte de l'avis d'abandon de la même demande (relecture R14).
    reason: "introuvable",
    since: new Date(0),
  });
  return true;
}

/**
 * Durée minimale d'un épisode d'abandon (A558) : entre le 1ᵉʳ et le 6ᵉ échec
 * s'écoulent au moins 20 + 40 + 80 + 160 + 320 h (620 h, environ 26 jours),
 * plus 20 h avant la première relecture après une remise à zéro. Une
 * notification d'abandon plus ancienne appartient donc forcément à un épisode
 * précédent (avant une relance manuelle ou par le webhook) : fenêtre de
 * déduplication de la notification « Vérification DocuSign interrompue ».
 */
export function signatureAbandonEpisodeMinMs(): number {
  let total = 0;
  for (let failures = 1; failures < SIGNATURE_STATUS_CHECK_MAX_FAILURES; failures++) {
    total += signatureStatusCheckDelayMs(failures);
  }
  return total;
}

/**
 * Notification aux ADMIN_SOCIETE et GESTIONNAIRE, propre à la demande (lien
 * `?signature=<id>`, relecture R13) ; `since` borne la déduplication.
 */
async function notifySignatureManagers(
  request: { id: string; societyId: string; leaseId: string | null },
  content: { title: string; message: string; errorKey: string; since: Date; reason?: SignatureLinkReason }
): Promise<number> {
  try {
    const managers = await prisma.userSociety.findMany({
      where: { societyId: request.societyId, role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] } },
      select: { userId: true },
    });
    return await notifyRecipientsOnce({
      societyId: request.societyId,
      userIds: managers.map((m) => m.userId),
      type: "DOCUMENT_SIGNED",
      title: content.title,
      message: content.message,
      link: signatureRequestLink(request, content.reason),
      since: content.since,
    });
  } catch (error) {
    reportError(content.errorKey, error, { signatureRequestId: request.id });
    return 0;
  }
}

/**
 * Signalement des pannes générales de DocuSign (relecture R14) : elles ne
 * comptent pas dans le recul des relectures, mais le support doit voir une
 * panne longue. `reportError("signature.docusign.indisponible")` :
 * - reprise quotidienne : un signalement par passage s'il y a eu au moins une
 *   panne (nombre de demandes concernées, première erreur), donc un par jour ;
 * - bouton et renvoi : au plus un signalement par instance toutes les 20 h
 *   (mémoire du processus ; plusieurs instances peuvent chacune signaler une
 *   fois, regroupées sous le même libellé).
 */
export const DOCUSIGN_OUTAGE_REPORT_INTERVAL_MS = SIGNATURE_STALE_SYNC_MS;
let lastDocuSignOutageReportAt: number | null = null;

export function reportDocuSignOutage(
  error: unknown,
  context: Record<string, unknown>,
  now: Date,
  options: { throttle: boolean } = { throttle: true }
): boolean {
  if (
    options.throttle &&
    lastDocuSignOutageReportAt !== null &&
    Math.abs(now.getTime() - lastDocuSignOutageReportAt) < DOCUSIGN_OUTAGE_REPORT_INTERVAL_MS
  ) {
    return false;
  }
  lastDocuSignOutageReportAt = now.getTime();
  reportError("signature.docusign.indisponible", error, {
    ...context,
    nature: docuSignFailureNature(error),
  });
  return true;
}

/** Délai de panne générale avant l'avis d'envoi incertain bloqué (décision du 17/12/2026 : 3 jours). */
export const UNCERTAIN_SEND_BLOCKED_NOTICE_MS = 3 * 24 * 60 * 60 * 1000;
/** Tolérance sur ce délai (passage quotidien un peu plus tôt que la veille). */
export const UNCERTAIN_SEND_BLOCKED_TOLERANCE_MS = 60 * 60 * 1000;

/**
 * Décision du 17/12/2026 (« Signalement après N jours ») : un envoi incertain
 * (`CREATING` / `FAILED` doté d'une enveloppe) reste bloqué pendant une panne
 * générale de DocuSign — aucun déblocage d'office. Quand la panne dure depuis
 * plus de 3 jours pour cette demande (`statusUnavailableSince`), les
 * gestionnaires reçoivent UN avis par épisode de panne (lien `…&motif=bloque`,
 * fenêtre de déduplication = début de la panne en cours) qui explique le
 * blocage et invite à vérifier dans DocuSign ou à contacter le support ; un
 * `reportError("signature.envoi-incertain.bloque")` suit la même règle
 * (réservation `blockedNoticeSentAt`, décision du 17/12/2026 « Un avis par
 * panne »). Décision « Deux libellés » : le texte dit « DocuSign ne répond
 * pas » pour une panne, « DocuSign refuse l'accès de l'application :
 * contactez le support » pour un refus d'authentification ou une
 * configuration illisible (`error` = erreur du passage qui émet l'avis).
 * Retourne true si l'avis vient d'être créé.
 */
async function notifyBlockedUncertainSend(
  request: { id: string; societyId: string; status: SignatureStatus; documentName: string; leaseId: string | null },
  since: Date,
  now: Date,
  error: unknown
): Promise<boolean> {
  if (request.status !== "CREATING" && request.status !== "FAILED") return false;
  // Tolérance d'une heure : une tâche quotidienne qui passe un peu plus tôt
  // que la veille prévient quand même au 3ᵉ jour (relecture R15).
  if (now.getTime() - since.getTime() < UNCERTAIN_SEND_BLOCKED_NOTICE_MS - UNCERTAIN_SEND_BLOCKED_TOLERANCE_MS) return false;
  // Réservation atomique de l'avis, une fois par épisode de panne (relecture
  // R15 ; décision du 17/12/2026 « Un avis par panne ») : libre si aucun avis
  // n'a été émis ou si le dernier date d'une panne précédente (antérieur au
  // début de la panne en cours). Le signalement au support part même sans
  // aucun gestionnaire, et deux passages simultanés n'en émettent qu'un.
  const claimed = await prisma.signatureRequest.updateMany({
    where: {
      id: request.id,
      status: request.status,
      // Relecture R17 : le début de panne en base doit être celui qui a
      // déclenché l'avis (une réponse de DocuSign au bouton l'a peut-être
      // effacé entre-temps : pas d'avis « DocuSign ne répond pas »).
      statusUnavailableSince: since,
      OR: [{ blockedNoticeSentAt: null }, { blockedNoticeSentAt: { lt: since } }],
    },
    data: { blockedNoticeSentAt: now },
  });
  if (claimed.count !== 1) return false;
  const nature = docuSignFailureNature(error);
  const reportText = {
    configuration: "Envoi incertain bloqué : configuration DocuSign absente ou illisible",
    acces_refuse: "Envoi incertain bloqué : DocuSign refuse l'accès",
    sans_reponse: "Envoi incertain bloqué par une panne de DocuSign",
  }[nature];
  reportError("signature.envoi-incertain.bloque", new Error(reportText), {
    signatureRequestId: request.id,
    unavailableSince: since.toISOString(),
    nature,
  });
  // Les libellés de refus et de configuration invitent déjà à contacter le support.
  const advice = nature === "sans_reponse" ? " Vérifiez l'enveloppe directement dans DocuSign ou contactez le support." : "";
  await notifySignatureManagers(request, {
    title: "Envoi en signature bloqué",
    message: `L'envoi de « ${request.documentName} » à DocuSign n'a pas pu être vérifié depuis le ${since.toLocaleDateString("fr-FR")}. ${docuSignOutageLabel(error)}. Le document reste bloqué pour éviter un double envoi.${advice}`,
    errorKey: "signature.envoi-incertain.bloque.notification",
    reason: "bloque",
    // Fenêtre = début de la panne en cours : un nouvel épisode prévient de nouveau.
    since,
  });
  return true;
}

/**
 * Décision « Erreur ordinaire » (relecture R20) : DocuSign a répondu à la
 * recherche d'un envoi sans enveloppe par un refus (403 ou autre 4xx). Ce
 * n'est pas une panne : aucun début de panne, aucun avis ; la réponse de
 * DocuSign termine une éventuelle panne en cours (`statusUnavailableSince`
 * effacé, relecture R15). Pour une demande `CREATING` (bloquante), le support
 * est prévenu UNE fois par demande : réservation atomique de
 * `blockedNoticeSentAt` (dernier signalement émis pour la demande) là où il
 * est nul — une panne ultérieure (début postérieur) peut toujours donner son
 * avis « Envoi en signature bloqué ». Limite assumée (décision « Garder,
 * documenter ») : si un avis « Envoi en signature bloqué » est déjà parti
 * pour la demande, la colonne est remplie et le refus n'est pas signalé ;
 * seul le bouton de la fiche le révèle. Une demande `FAILED` (non bloquante,
 * renvoyable) ne réserve jamais la colonne (relecture R21) : le refus est
 * seulement journalisé, et le renvoi l'annonce.
 */
async function recordSearchRefusal(
  request: { id: string; status: SignatureStatus },
  error: unknown,
  now: Date
): Promise<void> {
  await prisma.signatureRequest.updateMany({
    where: { id: request.id, status: request.status, envelopeId: null, statusUnavailableSince: { not: null } },
    data: { statusUnavailableSince: null },
  });
  if (request.status !== "CREATING") {
    console.error("[retryPendingSignatureWork] recherche refusée par DocuSign (demande non bloquante)", request.id, error);
    return;
  }
  const claimed = await prisma.signatureRequest.updateMany({
    where: { id: request.id, status: "CREATING", envelopeId: null, blockedNoticeSentAt: null },
    data: { blockedNoticeSentAt: now },
  });
  if (claimed.count === 1) {
    reportError("signature.reprise.recherche-refusee", error, { signatureRequestId: request.id, status: request.status });
  }
}

/** Date la tentative (rotation équitable des demandes sans enveloppe, relecture R17). */
async function touchUnattachedAttempt(request: { id: string; status: SignatureStatus }, now: Date): Promise<void> {
  await prisma.signatureRequest.updateMany({
    where: { id: request.id, status: request.status, envelopeId: null },
    data: { updatedAt: now },
  });
}

/**
 * Décision du 17/12/2026 appliquée à l'envoi incertain SANS enveloppe
 * (`CREATING`, réponse de DocuSign perdue — relecture R15) : la recherche par
 * référence de corrélation a échoué sur une panne générale. Début de la panne
 * noté une fois, avis et signalement après 3 jours comme pour un envoi
 * incertain doté d'une enveloppe. Retourne true si l'avis vient d'être émis.
 */
async function recordUnattachedOutage(
  request: { id: string; societyId: string; status: SignatureStatus; documentName: string; leaseId: string | null; statusUnavailableSince: Date | null },
  now: Date,
  error: unknown
): Promise<boolean> {
  const since = request.statusUnavailableSince ?? now;
  if (!request.statusUnavailableSince) {
    await prisma.signatureRequest.updateMany({
      where: { id: request.id, status: request.status, envelopeId: null, statusUnavailableSince: null },
      data: { statusUnavailableSince: now },
    });
  }
  return notifyBlockedUncertainSend(request, since, now, error);
}

/**
 * Relit l'enveloppe d'une demande chez DocuSign et applique le résultat
 * (décisions du 16/12/2026). Partagée par la reprise quotidienne (demandes
 * envoyées sans évolution et « envois incertains »), le renvoi d'un document
 * et le bouton « Vérifier auprès de DocuSign ».
 * - Lecture réussie : transition conditionnelle vers le vrai statut (SENT,
 *   DELIVERED, COMPLETED, DECLINED, VOIDED) ; sans transition, la demande est
 *   datée et son suivi remis à zéro. L'archivage du PDF signé reste à
 *   l'appelant.
 * - Introuvable confirmé : `releaseMissingEnvelope`.
 * - Panne générale : rien n'est compté ; avec `countFailure`, la demande est
 *   seulement datée (`updatedAt`) pour laisser passer les suivantes.
 * - Autre refus : avec `countFailure`, échec compté (recul exponentiel,
 *   abandon signalé au 6ᵉ, A558).
 */
export async function checkSignatureEnvelope(
  request: SignatureEnvelopeCheckRequest,
  now: Date,
  options: { countFailure: boolean }
): Promise<SignatureEnvelopeCheck> {
  const read = await readEnvelopeConfirmingAbsence(request.envelopeId);
  if (read.kind === "not_found") {
    await releaseMissingEnvelope(request, now);
    return { kind: "released" };
  }
  if (read.kind === "general") {
    if (!options.countFailure) {
      // Bouton ou renvoi : la reprise quotidienne fait son propre signalement.
      reportDocuSignOutage(read.error, { signatureRequestId: request.id, source: "manuel" }, now);
    }
    const since = await recordEnvelopeOutage(request, now, options);
    return { kind: "unavailable", error: read.error, since };
  }
  if (read.kind !== "read") {
    if (!options.countFailure && request.statusUnavailableSince !== null) {
      // DocuSign a répondu (refus) au bouton ou au renvoi : la panne générale
      // est terminée (relecture R15 ; avec countFailure, recordStatusCheckFailure
      // l'efface).
      await prisma.signatureRequest.updateMany({
        where: { id: request.id, statusUnavailableSince: { not: null } },
        data: { statusUnavailableSince: null },
      });
    }
    const abandoned = options.countFailure ? await recordStatusCheckFailure(request, now) : false;
    return { kind: "envelope_error", error: read.error, abandoned };
  }
  const { envelope } = read;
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
  if (!changed) {
    await prisma.signatureRequest.updateMany({
      where: { id: request.id, status: request.status },
      data: { updatedAt: now, ...SIGNATURE_STATUS_CHECK_RESET },
    });
  }
  return { kind: "read", next, changed };
}

/**
 * Décision du 17/12/2026 : début de la panne générale noté une fois (premier
 * échec général depuis la dernière réponse de DocuSign). Avec `countFailure`
 * (reprise), la demande est datée pour laisser passer les suivantes. Partagé
 * par la relecture et par la reprise arrêtée après une coupure (relecture
 * R19). Retourne le début de la panne en cours.
 */
async function recordEnvelopeOutage(
  request: SignatureEnvelopeCheckRequest,
  now: Date,
  options: { countFailure: boolean }
): Promise<Date> {
  const since = request.statusUnavailableSince ?? now;
  if (!request.statusUnavailableSince) {
    await prisma.signatureRequest.updateMany({
      where: { id: request.id, status: request.status, envelopeId: request.envelopeId, statusUnavailableSince: null },
      data: options.countFailure ? { updatedAt: now, statusUnavailableSince: now } : { statusUnavailableSince: now },
    });
  } else if (options.countFailure) {
    await prisma.signatureRequest.updateMany({
      where: { id: request.id, status: request.status, envelopeId: request.envelopeId },
      data: { updatedAt: now },
    });
  }
  return since;
}

/**
 * Relecture R19 : budget de temps de la reprise quotidienne (tâche
 * `lease-alerts`, durée maximale par défaut de la fonction : 300 s). Aucun
 * nouvel appel à DocuSign n'est lancé après `SIGNATURE_RETRY_BUDGET_MS`
 * (l'appel en cours tient dans ses délais : 20 s pour le jeton et chaque
 * lecture) ; les archivages de PDF signés, qui passent en premier et peuvent
 * durer 120 s chacun, ne sont plus lancés après
 * `SIGNATURE_ARCHIVE_PHASE_BUDGET_MS`, pour laisser le temps aux envois
 * incertains et à l'avis « Envoi en signature bloqué ». Les demandes non
 * traitées passent au passage suivant (compteur `skipped`).
 */
export const SIGNATURE_RETRY_BUDGET_MS = 200_000;
export const SIGNATURE_ARCHIVE_PHASE_BUDGET_MS = 30_000;

/**
 * Relecture R20 : durée maximale de la fonction (300 s par défaut) et temps à
 * garder pour un archivage lancé juste après une relecture qui trouve
 * l'enveloppe signée : jeton à refaire (20 s) + téléchargement (120 s) +
 * marge (10 s). Sans ce temps, l'archivage est laissé à la boucle des
 * archivages du passage suivant (compteur `skipped`). Pire cas d'un passage
 * (temps comptés depuis le début de la route) : archivages lancés dans les
 * 30 s qui suivent le début de la reprise ET avant 150 s (fin avant 290 s), relectures lancées avant
 * 200 s (jeton + lecture + seconde lecture de confirmation = 60 s, fin avant
 * 260 s), archivage après relecture lancé avant 150 s (fin avant 290 s).
 */
export const SIGNATURE_FUNCTION_LIMIT_MS = 300_000;
export const SIGNATURE_INLINE_ARCHIVE_RESERVE_MS = 150_000;

/**
 * A558 : enregistre un échec de lecture propre à l'enveloppe (jamais une
 * panne générale). Chaque tentative date la demande (`updatedAt`) : elle passe
 * derrière les autres au passage suivant. La prochaine vérification est
 * différée (recul exponentiel) ; au bout de SIGNATURE_STATUS_CHECK_MAX_FAILURES
 * échecs, la vérification automatique s'arrête et les gestionnaires sont
 * prévenus, une fois par demande (le bouton « Vérifier auprès de DocuSign »
 * reste disponible et relance le suivi). Retourne true si la vérification
 * vient d'être abandonnée.
 */
async function recordStatusCheckFailure(request: SignatureEnvelopeCheckRequest, now: Date): Promise<boolean> {
  const failures = request.statusCheckFailures + 1;
  const abandoned = failures >= SIGNATURE_STATUS_CHECK_MAX_FAILURES;
  const written = await prisma.signatureRequest.updateMany({
    where: { id: request.id, status: request.status, statusCheckFailures: request.statusCheckFailures },
    data: {
      updatedAt: now,
      statusCheckFailures: failures,
      statusCheckNextAt: abandoned ? null : new Date(now.getTime() + signatureStatusCheckDelayMs(failures)),
      // DocuSign a répondu (refus) : ce n'est pas une panne générale.
      statusUnavailableSince: null,
    },
  });
  if (!abandoned || written.count !== 1) return false;
  reportError("signature.verification.abandonnee", new Error("Vérification DocuSign interrompue"), {
    signatureRequestId: request.id,
    failures,
  });
  await notifySignatureManagers(request, {
    title: "Vérification DocuSign interrompue",
    message: `L'état de « ${request.documentName} » n'a pas pu être lu chez DocuSign après ${failures} essais : la vérification automatique est arrêtée. Utilisez « Vérifier auprès de DocuSign ».`,
    errorKey: "signature.verification.abandonnee.notification",
    // Une relance (bouton, webhook) suivie d'un nouvel abandon prévient de nouveau.
    since: new Date(now.getTime() - signatureAbandonEpisodeMinMs()),
  });
  return true;
}

const ENVELOPE_CHECK_SELECT = {
  id: true,
  societyId: true,
  status: true,
  envelopeId: true,
  documentName: true,
  leaseId: true,
  statusCheckFailures: true,
  statusUnavailableSince: true,
} as const;

/**
 * Reprise quotidienne (tâche lease-alerts) :
 * - PDF signés non archivés (moins de 5 essais) ;
 * - « envois incertains » (`CREATING` ou `FAILED` dotés d'une enveloppe) :
 *   enveloppe lue chez DocuSign et vrai statut appliqué (décision du
 *   16/12/2026) ; DocuSign indisponible → la demande reste bloquante ;
 * - demandes restées « envoi en cours » plus de 15 minutes, ou en échec
 *   depuis moins de 30 jours, rattachées à leur enveloppe si DocuSign l'a
 *   créée malgré tout, sinon passées en échec ;
 * - demandes envoyées sans évolution depuis 20 h, relues chez DocuSign (A435),
 *   avec recul exponentiel et abandon signalé des lectures en échec propres à
 *   l'enveloppe (A558) ; une panne générale ne compte pas ;
 * - enveloppe introuvable confirmée → demande débloquée (FAILED).
 */
export async function retryPendingSignatureWork(
  now = new Date(),
  limit = 20,
  options: { clock?: () => number; startedAt?: number } = {}
) {
  // Relecture R19 : budget de temps (horloge réelle, `now` pouvant être une
  // date de référence) et arrêt des appels à DocuSign dès la première coupure
  // (délai dépassé, réseau, configuration ou jeton refusés) : les envois
  // incertains restants sont alors traités comme en panne, sans appel.
  const clock = options.clock ?? Date.now;
  // Relecture R21 : le budget part du début de la route (`startedAt`), pas du
  // début de la reprise — les tâches qui la précèdent ne mangent pas la marge.
  const startedAt = options.startedAt ?? clock();
  // Relecture R22 : la fenêtre des archivages (30 s) se compte depuis le
  // début de la reprise ; les limites absolues, depuis le début de la route.
  const retryStartedAt = clock();
  // `halted` : coupure constatée sur une LECTURE (ou recherche) — arrête les
  // appels du passage. `archiveHalted` : coupure du téléchargement d'un PDF
  // signé — n'arrête que les archivages (relecture R20 : un PDF trop long à
  // télécharger ne dit rien de la lecture des enveloppes).
  const pass: { halted: { error: unknown } | null; archiveHalted: boolean } = { halted: null, archiveHalted: false };
  const callAllowed = (budgetMs = SIGNATURE_RETRY_BUDGET_MS) =>
    pass.halted === null && clock() - startedAt < budgetMs;
  const noteFailure = (error: unknown) => {
    if (pass.halted === null && isDocuSignConnectionFailure(error)) pass.halted = { error };
  };
  const summary = {
    archived: 0,
    archiveErrors: 0,
    reattached: 0,
    markedFailed: 0,
    statusChecked: 0,
    statusUpdated: 0,
    statusErrors: 0,
    statusUnavailable: 0,
    blockedNotified: 0,
    statusAbandoned: 0,
    released: 0,
    repaired: 0,
    skipped: 0,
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
    if (
      pass.archiveHalted ||
      !callAllowed(SIGNATURE_FUNCTION_LIMIT_MS - SIGNATURE_INLINE_ARCHIVE_RESERVE_MS) ||
      clock() - retryStartedAt >= SIGNATURE_ARCHIVE_PHASE_BUDGET_MS
    ) {
      summary.skipped++;
      continue;
    }
    const result = await archiveSignedDocument(id);
    if (result.status === "archived") summary.archived++;
    if (result.status === "error") {
      summary.archiveErrors++;
      if (result.docuSignError !== undefined && isDocuSignConnectionFailure(result.docuSignError)) {
        pass.archiveHalted = true;
      }
    }
  }

  const outage: { first: { error: unknown } | null } = { first: null };
  const checkAndCount = async (request: SignatureEnvelopeCheckRequest, onRead: () => void) => {
    const check = await checkSignatureEnvelope(request, now, { countFailure: true });
    if (check.kind === "released") {
      summary.released++;
      return;
    }
    if (check.kind === "unavailable") {
      summary.statusUnavailable++;
      outage.first ??= { error: check.error };
      noteFailure(check.error);
      console.error("[retryPendingSignatureWork] DocuSign indisponible", request.id, check.error);
      if (await notifyBlockedUncertainSend(request, check.since, now, check.error)) summary.blockedNotified++;
      return;
    }
    if (check.kind === "envelope_error") {
      summary.statusErrors++;
      if (check.abandoned) summary.statusAbandoned++;
      console.error("[retryPendingSignatureWork] lecture du statut", request.id, check.error);
      return;
    }
    onRead();
    if (check.changed) {
      summary.statusUpdated++;
      if (check.next === "COMPLETED") {
        // Relecture R20 : archivage lancé seulement s'il reste le temps d'un
        // téléchargement complet, et jamais après une coupure des archivages ;
        // sinon la boucle des archivages du passage suivant le reprend.
        if (pass.archiveHalted || !callAllowed(SIGNATURE_FUNCTION_LIMIT_MS - SIGNATURE_INLINE_ARCHIVE_RESERVE_MS)) {
          summary.skipped++;
          return;
        }
        const archived = await archiveSignedDocument(request.id);
        if (archived.status === "archived") summary.archived++;
        if (archived.status === "error") {
          summary.archiveErrors++;
          if (archived.docuSignError !== undefined && isDocuSignConnectionFailure(archived.docuSignError)) {
            pass.archiveHalted = true;
          }
        }
      }
    }
  };

  // A557, décision du 16/12/2026 (« Interroger DocuSign ») : envois incertains
  // (enveloppe rattachée, statut resté CREATING ou FAILED) relus chez DocuSign,
  // jamais remis SENT à l'aveugle.
  try {
    const attachedUnsent = await prisma.signatureRequest.findMany({
      where: {
        ...ATTACHED_UNSENT_WHERE,
        statusCheckFailures: { lt: SIGNATURE_STATUS_CHECK_MAX_FAILURES },
        OR: [{ statusCheckNextAt: null }, { statusCheckNextAt: { lte: now } }],
      },
      select: ENVELOPE_CHECK_SELECT,
      orderBy: { updatedAt: "asc" },
      take: limit,
    });
    for (const request of Array.isArray(attachedUnsent) ? attachedUnsent : []) {
      if (!request.envelopeId) continue;
      try {
        const attached = { ...request, envelopeId: request.envelopeId };
        if (!callAllowed()) {
          if (pass.halted) {
            // Coupure constatée plus tôt dans le passage : même effet qu'une
            // panne générale pour cette demande, sans appel.
            summary.statusUnavailable++;
            outage.first ??= { error: pass.halted.error };
            const since = await recordEnvelopeOutage(attached, now, { countFailure: true });
            if (await notifyBlockedUncertainSend(attached, since, now, pass.halted.error)) summary.blockedNotified++;
          } else {
            summary.skipped++;
          }
          continue;
        }
        await checkAndCount(attached, () => {
          summary.repaired++;
        });
      } catch (error) {
        summary.statusErrors++;
        console.error("[retryPendingSignatureWork] envoi incertain", request.id, error);
      }
    }
  } catch (error) {
    console.error("[retryPendingSignatureWork] envois incertains", error);
  }

  // Relecture R17 (famine) : deux requêtes séparées, chacune avec sa limite
  // et triée par dernière tentative (`updatedAt`, daté à chaque essai) — les
  // envois perdus (`CREATING`) d'abord. Avant, une seule requête sans tri
  // mêlait les `FAILED` de moins de 30 jours de toutes les sociétés : vingt
  // échecs récents suffisaient à ne jamais examiner un `CREATING` perdu.
  const staleCreating = new Date(now.getTime() - CREATING_STALE_MS);
  const failedWindow = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const unattachedSelect = {
    id: true,
    societyId: true,
    status: true,
    createdAt: true,
    documentName: true,
    leaseId: true,
    statusUnavailableSince: true,
  } as const;
  const lostCreating = await prisma.signatureRequest.findMany({
    where: { envelopeId: null, status: "CREATING", createdAt: { lt: staleCreating } },
    select: unattachedSelect,
    orderBy: { updatedAt: "asc" },
    take: limit,
  });
  const recentFailed = await prisma.signatureRequest.findMany({
    where: { envelopeId: null, status: "FAILED", createdAt: { gte: failedWindow } },
    select: unattachedSelect,
    orderBy: { updatedAt: "asc" },
    take: limit,
  });
  const unattached = [
    ...(Array.isArray(lostCreating) ? lostCreating : []),
    ...(Array.isArray(recentFailed) ? recentFailed : []),
  ];
  for (const request of unattached) {
    if (!callAllowed()) {
      if (pass.halted && request.status === "CREATING") {
        summary.statusUnavailable++;
        outage.first ??= { error: pass.halted.error };
        try {
          await touchUnattachedAttempt(request, now);
          if (await recordUnattachedOutage(request, now, pass.halted.error)) summary.blockedNotified++;
        } catch (recordError) {
          console.error("[retryPendingSignatureWork] panne non enregistrée", request.id, recordError);
        }
      } else {
        summary.skipped++;
      }
      continue;
    }
    try {
      const envelopeId = await reconcileUnattachedSignatureRequest(request);
      if (envelopeId) {
        summary.reattached++;
      } else if (request.status === "CREATING") {
        if (await failUnfoundCreatingRequest(request.id)) summary.markedFailed++;
      } else {
        await touchUnattachedAttempt(request, now);
      }
    } catch (error) {
      console.error("[retryPendingSignatureWork] rattachement", request.id, error);
      await touchUnattachedAttempt(request, now).catch(() => undefined);
      if (isDocuSignSearchRefusal(error)) {
        // Décision « Erreur ordinaire » : DocuSign refuse la recherche (403…).
        // Ni panne ni avis : la demande reste telle quelle (bloquante si
        // CREATING) ; signalée au support une seule fois par demande.
        try {
          await recordSearchRefusal(request, error, now);
        } catch (recordError) {
          console.error("[retryPendingSignatureWork] refus non enregistré", request.id, recordError);
        }
        continue;
      }
      if (!isDocuSignUnavailableError(error)) {
        // Relecture R17 : erreur hors DocuSign (code, base) — jamais comptée
        // comme une panne de DocuSign, ni annoncée comme telle.
        reportError("signature.reprise.rattachement", error, { signatureRequestId: request.id });
        continue;
      }
      noteFailure(error);
      // Relecture R15 : envoi incertain sans enveloppe (CREATING) et panne
      // générale de DocuSign → même règle que l'envoi incertain doté d'une
      // enveloppe (décision du 17/12/2026).
      if (request.status === "CREATING") {
        summary.statusUnavailable++;
        outage.first ??= { error };
        try {
          if (await recordUnattachedOutage(request, now, error)) summary.blockedNotified++;
        } catch (recordError) {
          console.error("[retryPendingSignatureWork] panne non enregistrée", request.id, recordError);
        }
      }
    }
  }

  // A435 : notification finale perdue. Les demandes envoyées (SENT ou
  // DELIVERED) sans évolution depuis 20 h sont relues chez DocuSign, les plus
  // anciennement vérifiées d'abord. Toute tentative date la demande
  // (`updatedAt`). A558 : un échec propre à l'enveloppe diffère la prochaine
  // vérification (recul exponentiel) et l'abandonne au bout de
  // SIGNATURE_STATUS_CHECK_MAX_FAILURES échecs ; une panne générale ne compte
  // pas (relecture R13 : une panne de quatre semaines n'abandonne rien).
  const staleSent = new Date(now.getTime() - SIGNATURE_STALE_SYNC_MS);
  const stalePending = await prisma.signatureRequest.findMany({
    where: {
      status: { in: ["SENT", "DELIVERED"] },
      envelopeId: { not: null },
      updatedAt: { lt: staleSent },
      statusCheckFailures: { lt: SIGNATURE_STATUS_CHECK_MAX_FAILURES },
      OR: [{ statusCheckNextAt: null }, { statusCheckNextAt: { lte: now } }],
    },
    select: ENVELOPE_CHECK_SELECT,
    orderBy: { updatedAt: "asc" },
    take: limit,
  });
  for (const request of Array.isArray(stalePending) ? stalePending : []) {
    if (!request.envelopeId) continue;
    if (!callAllowed()) {
      summary.skipped++;
      continue;
    }
    try {
      await checkAndCount({ ...request, envelopeId: request.envelopeId }, () => {
        summary.statusChecked++;
      });
    } catch (error) {
      summary.statusErrors++;
      console.error("[retryPendingSignatureWork] mise à jour du statut", request.id, error);
    }
  }

  // Relecture R14 : panne générale signalée au support une fois par passage.
  if (outage.first) {
    reportDocuSignOutage(outage.first.error, { unavailable: summary.statusUnavailable, source: "reprise" }, now, { throttle: false });
  }

  return summary;
}
