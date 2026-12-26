"use server";

import { leaseFileReference } from "@/lib/lease-file-reference";
import { leaseDocumentsForDisplay } from "@/lib/lease-documents-for-display";
import { isBankDocument } from "@/lib/bank-document";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { checkSignatureFeature } from "@/lib/plan-limits";
import { createAuditLog } from "@/lib/audit";
import {
  createEnvelope,
  getEmbeddedSigningUrl,
  voidEnvelope,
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
  attachEnvelopeAsSent,
  ATTACHED_UNSENT_WHERE,
  PENDING_SIGNATURE_STATUSES,
  SIGNATURE_CORRELATION_FIELD,
} from "@/lib/signature-transitions";
import {
  archiveSignedDocument,
  checkSignatureEnvelope,
  CREATING_STALE_MS,
  failUnfoundCreatingRequest,
  reconcileUnattachedSignatureRequest,
} from "@/lib/signature-archive";
import {
  docuSignFailureNature,
  docuSignOutageLabel,
  isDefiniteEnvelopeRejection,
  isDocuSignSearchRefusal,
  isDocuSignUnavailableError,
} from "@/lib/docusign-errors";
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

/**
 * L'identifiant désigne-t-il un document ou un bail de la société, hors
 * corbeille (`deletedAt` nul, audit A559) ?
 */
async function isSocietyDocumentOrLease(societyId: string, id: string): Promise<boolean> {
  const [document, lease] = await Promise.all([
    prisma.document.findFirst({ where: { id, societyId, deletedAt: null }, select: { id: true } }),
    prisma.lease.findFirst({ where: { id, societyId, deletedAt: null }, select: { id: true } }),
  ]);
  return Boolean(document || lease);
}


// ── Réservation puis envoi (audit Codex A127 / A128, audit A432 à A434) ──

type SignatureReservation =
  | { kind: "reserved"; id: string; tenantId: string | null }
  | { kind: "existing"; id: string; message: string; unconfirmed: { createdAt: Date } | null }
  | { kind: "stale" }
  | { kind: "deleted" };

/** A559 : bail ou document placé dans la corbeille. */
const DOCUMENT_DELETED_MESSAGE =
  "Ce document a été placé dans la corbeille : il ne peut pas être envoyé à la signature. Aucune enveloppe n'a été créée.";

/**
 * Échec de la relecture d'un envoi incertain juste avant la réservation :
 * refus de lire l'enveloppe (« 403 par enveloppe »), ou panne générale qui
 * n'est pas une absence de réponse (accès refusé, configuration absente ou
 * illisible), avec son libellé visible.
 */
type PriorReadFailure = { kind: "envelope" } | { kind: "refused"; label: string } | null;

function existingSignatureMessage(
  existing: {
    signerName: string;
    createdAt: Date;
    status: string;
    envelopeId: string | null;
  },
  readFailure: PriorReadFailure = null
): string {
  const date = existing.createdAt.toLocaleDateString("fr-FR");
  if ((existing.status === "CREATING" || existing.status === "FAILED") && existing.envelopeId) {
    // Décision « 403 par enveloppe » : DocuSign a répondu, mais refuse la
    // lecture de cette enveloppe ; elle existe, le renvoi reste bloqué.
    if (readFailure?.kind === "envelope") {
      return `L'envoi précédent de ce document (pour ${existing.signerName}, le ${date}) n'a pas pu être vérifié : DocuSign refuse la lecture de son enveloppe. Aucune nouvelle enveloppe n'a été créée ; le document reste bloqué pour éviter un double envoi. Vérifiez l'enveloppe directement dans DocuSign ou contactez le support.`;
    }
    // Décisions « Deux libellés » et « Troisième libellé » : même blocage.
    if (readFailure?.kind === "refused") {
      return `L'envoi précédent de ce document (pour ${existing.signerName}, le ${date}) n'a pas pu être vérifié : ${readFailure.label}. Aucune nouvelle enveloppe n'a été créée ; le document reste bloqué pour éviter un double envoi.`;
    }
    return `L'envoi précédent de ce document (pour ${existing.signerName}, le ${date}) n'a pas pu être vérifié : DocuSign ne répond pas pour le moment. Aucune nouvelle enveloppe n'a été créée ; la vérification sera refaite automatiquement chaque jour (ou par « Vérifier auprès de DocuSign » sur le bail), puis le document pourra être renvoyé si nécessaire.`;
  }
  if (existing.status === "CREATING" && !existing.envelopeId) {
    return `Un envoi de ce document à DocuSign (pour ${existing.signerName}, le ${date}) n'est pas encore confirmé : aucune nouvelle enveloppe n'a été créée. Utilisez « Vérifier auprès de DocuSign » sur le bail avant tout renvoi.`;
  }
  return `Une demande de signature est déjà en cours pour ce document (envoyée à ${existing.signerName} le ${date}) : aucune nouvelle enveloppe n'a été créée.`;
}

/** Pièce de secours rattachée au bail, au lot ou au titulaire. */
async function referencedLeaseDocument(
  db: Pick<Prisma.TransactionClient, "document">, id: string, societyId: string,
  lease: { id: string; tenantId: string; lotId: string },
) {
  const rows = await leaseDocumentsForDisplay(db, societyId, lease.id, lease);
  const doc = rows.find(row => row.category === "bail" && !isBankDocument(row));
  if (!doc || doc.id !== id) return null;
  const path = extractSocietyStoragePath(doc.storagePath || doc.fileUrl || "", societyId);
  return path ? { id, path, parentId: doc.versionOf ?? doc.id } : null;
}

function currentLeaseFilePath(
  lease: { leaseFileStoragePath: string | null; leaseFileUrl?: string | null },
  societyId: string
): string | null {
  const reference = lease.leaseFileStoragePath ?? lease.leaseFileUrl ?? null;
  return reference ? extractSocietyStoragePath(reference, societyId) : null;
}

/**
 * Enregistre la demande au statut CREATING AVANT tout envoi à DocuSign, sous
 * verrou de ligne du bail ou du document (FOR NO KEY UPDATE) : deux demandes
 * simultanées pour le même document ne créent qu'une enveloppe, la seconde
 * reçoit la demande en cours.
 *
 * A432 : une demande CREATING bloque un renvoi quel que soit son âge (envoi
 * dont la réponse de DocuSign n'a pas été reçue : l'enveloppe existe peut-être).
 * Elle est levée par le rattachement de l'enveloppe ou par la recherche qui ne
 * trouve rien (bouton « Vérifier auprès de DocuSign », reprise quotidienne).
 *
 * A433 : `expectedLeaseFilePath` = version du PDF du bail lue avant le
 * téléchargement ; relue sous verrou, un remplacement intervenu entre-temps
 * fait renoncer (`stale`).
 *
 * A434 : le titulaire du bail est figé dans la demande (`tenantId`), lu sous
 * le même verrou.
 *
 * A557, décision du 16/12/2026 : une demande du même bail ou document restée
 * `CREATING` / `FAILED` alors qu'une enveloppe lui est rattachée (envoi
 * incertain) bloque l'envoi comme une demande en cours. Elle n'est plus
 * remise `SENT` à l'aveugle : `reconcilePriorFailedRequests` l'a lue chez
 * DocuSign juste avant ; si DocuSign n'a pas répondu, elle reste bloquante.
 *
 * A559 : un bail ou document verrouillé placé dans la corbeille entre-temps
 * (`deletedAt` relu sous verrou) fait renoncer (`deleted`).
 */
async function reserveSignatureRequest(
  data: Omit<Prisma.SignatureRequestUncheckedCreateInput, "status" | "envelopeId" | "tenantId">,
  options: { fallback?: { id: string; path: string; parentId: string }; expectedLeaseFilePath?: string | null; readFailure?: PriorReadFailure } = {}
): Promise<SignatureReservation> {
  const keys = [...new Set([data.leaseId, data.documentId].filter((k): k is string => Boolean(k)))];

  return prisma.$transaction(async (tx) => {
    // Le dépôt d’une nouvelle version verrouille la racine de la série GED.
    const lockKeys = new Set(keys);
    if (options.fallback) lockKeys.add(options.fallback.parentId);
    for (const key of [...lockKeys].sort()) {
      const leases = await tx.$queryRaw<Array<{ id: string; deletedAt: Date | null }>>`SELECT id, "deletedAt" FROM "Lease" WHERE id = ${key} AND "societyId" = ${data.societyId} FOR NO KEY UPDATE`;
      const documents = await tx.$queryRaw<Array<{ id: string; deletedAt: Date | null }>>`SELECT id, "deletedAt" FROM "Document" WHERE id = ${key} AND "societyId" = ${data.societyId} FOR NO KEY UPDATE`;
      const locked = [...(Array.isArray(leases) ? leases : []), ...(Array.isArray(documents) ? documents : [])];
      if (locked.some((row) => row.deletedAt)) return { kind: "deleted" };
    }

    if (keys.length > 0) {
      const existing = await tx.signatureRequest.findFirst({
        where: {
          societyId: data.societyId,
          AND: [
            { OR: keys.flatMap((key) => [{ leaseId: key }, { documentId: key }]) },
            { OR: [{ status: { in: [...PENDING_SIGNATURE_STATUSES] } }, ATTACHED_UNSENT_WHERE] },
          ],
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, signerName: true, createdAt: true, status: true, envelopeId: true },
      });
      if (existing) {
        return {
          kind: "existing",
          id: existing.id,
          message: existingSignatureMessage(existing, options.readFailure ?? null),
          unconfirmed: existing.status === "CREATING" && !existing.envelopeId ? { createdAt: existing.createdAt } : null,
        };
      }
    }

    let tenantId: string | null = null;
    if (data.leaseId) {
      const lease = await tx.lease.findFirst({
        where: { id: data.leaseId, societyId: data.societyId },
        select: { id: true, tenantId: true, lotId: true, leaseFileStoragePath: true, leaseFileUrl: true },
      });
      if (
        options.expectedLeaseFilePath !== undefined &&
        lease &&
        currentLeaseFilePath(lease, data.societyId) !== options.expectedLeaseFilePath
      ) {
        return { kind: "stale" };
      }
      if (options.expectedLeaseFilePath !== undefined && !lease) return { kind: "deleted" };
      if (options.fallback && lease) {
        const current = await referencedLeaseDocument(tx, options.fallback.id, data.societyId, lease);
        if (!current || current.path !== options.fallback.path || current.parentId !== options.fallback.parentId) {
          return { kind: "stale" };
        }
      }
      tenantId = lease?.tenantId ?? null;
    }

    const record = await tx.signatureRequest.create({
      data: { ...data, tenantId, status: "CREATING", envelopeId: null },
      select: { id: true },
    });
    return { kind: "reserved", id: record.id, tenantId };
  });
}

/**
 * Rattache l'enveloppe envoyée (enveloppe + SENT en une écriture, A557) ; sans
 * effet si le webhook l'a déjà rattachée. Une coupure laisse la demande
 * `CREATING` sans enveloppe : envoi incertain, renvoi bloqué jusqu'à la
 * vérification (bouton, reprise quotidienne, webhook).
 */
async function attachEnvelope(signatureRequestId: string, envelopeId: string): Promise<void> {
  await attachEnvelopeAsSent(prisma, signatureRequestId, envelopeId);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function markSendFailed(signatureRequestId: string, error: unknown): Promise<void> {
  await prisma.signatureRequest
    .updateMany({
      where: { id: signatureRequestId, status: "CREATING", envelopeId: null },
      data: { status: "FAILED", sendError: errorMessage(error).slice(0, 500) },
    })
    .catch((e: unknown) => console.error("[signature] échec non enregistré", signatureRequestId, e));
}

/** Préfixe du motif d'une demande dont l'envoi reste à confirmer (statut CREATING). */
const SEND_UNCONFIRMED_PREFIX = "Réponse de DocuSign non reçue : envoi à confirmer";

/** A432 : résultat indéterminé, la réservation CREATING est conservée. */
async function markSendUnconfirmed(signatureRequestId: string, error: unknown): Promise<void> {
  await prisma.signatureRequest
    .updateMany({
      where: { id: signatureRequestId, status: "CREATING", envelopeId: null },
      data: { sendError: `${SEND_UNCONFIRMED_PREFIX} (${errorMessage(error)})`.slice(0, 500) },
    })
    .catch((e: unknown) => console.error("[signature] envoi à confirmer non enregistré", signatureRequestId, e));
}

const SEND_FAILED_MESSAGE =
  "L'envoi à DocuSign a échoué : la demande est marquée « Échec de l'envoi ». Vous pouvez la renvoyer.";

const SEND_UNCONFIRMED_MESSAGE =
  "La réponse de DocuSign n'a pas été reçue : l'enveloppe a peut-être été créée. La demande reste réservée et sera vérifiée (bouton « Vérifier auprès de DocuSign » du bail, ou automatiquement chaque jour) ; ne la renvoyez pas.";

const PRIOR_SEND_CHECK_FAILED_MESSAGE =
  "Impossible de vérifier auprès de DocuSign qu'un envoi précédent de ce document n'a pas abouti : aucune enveloppe n'a été créée. Réessayez dans quelques minutes.";

const PRIOR_SEND_SEARCH_REFUSED_MESSAGE =
  "DocuSign refuse la recherche d'un envoi précédent de ce document : aucune enveloppe n'a été créée. Vérifiez dans DocuSign ou contactez le support.";

/** Décisions « Deux libellés » et « Troisième libellé » : échec de la vérification préalable. */
function priorSendCheckFailedMessage(error: unknown): string {
  // Relecture R21 : un refus de la recherche est durable, « Réessayez dans
  // quelques minutes » serait trompeur.
  if (isDocuSignSearchRefusal(error)) return PRIOR_SEND_SEARCH_REFUSED_MESSAGE;
  if (docuSignFailureNature(error) === "sans_reponse") return PRIOR_SEND_CHECK_FAILED_MESSAGE;
  return `Impossible de vérifier qu'un envoi précédent de ce document n'a pas abouti : ${docuSignOutageLabel(error)}. Aucune enveloppe n'a été créée.`;
}

const UNCONFIRMED_DOCUMENT_MESSAGE =
  "Un envoi de ce document à DocuSign n'est pas encore confirmé et aucune enveloppe n'a été retrouvée pour l'instant : aucune nouvelle enveloppe n'a été créée. Renvoyez-le dans un quart d'heure : la vérification sera refaite et, si l'envoi précédent n'a pas abouti, le document partira.";

type UnconfirmedCheck = "attached" | "pending" | "failed";

/**
 * A432 (relecture) : vérification d'une demande restée « envoi en cours »
 * sans enveloppe, au renvoi d'un document par `createSignatureRequest`
 * (documents hors bail, sans bouton « Vérifier auprès de DocuSign »). Même
 * règle que ce bouton : enveloppe retrouvée → rattachée (`attached`) ; rien
 * chez DocuSign 15 min après la réservation → échec certain, renvoi possible
 * (`failed`) ; sinon la réservation est gardée (`pending`). Lève une
 * exception si DocuSign ne répond pas.
 */
async function checkUnconfirmedRequest(request: { id: string; createdAt: Date }): Promise<UnconfirmedCheck> {
  if (await reconcileUnattachedSignatureRequest(request)) return "attached";
  if (request.createdAt.getTime() < Date.now() - CREATING_STALE_MS && (await failUnfoundCreatingRequest(request.id))) {
    return "failed";
  }
  return "pending";
}

const LEASE_VERSION_REPLACED_MESSAGE =
  "Le PDF du bail a été remplacé depuis l'ouverture de cette page : rechargez la page et vérifiez la nouvelle version avant de l'envoyer à la signature. Aucune enveloppe n'a été créée.";

const DOCUMENT_VERSION_MISMATCH_MESSAGE =
  "Le fichier transmis ne correspond pas au document enregistré : rechargez la page avant de l'envoyer à la signature. Aucune enveloppe n'a été créée.";

/**
 * A432 : classe l'échec de création d'enveloppe. Refus certain → FAILED
 * (renvoyable) ; résultat indéterminé → la demande reste CREATING (renvoi
 * refusé jusqu'à vérification). Retourne le message à afficher.
 */
async function handleEnvelopeSendError(signatureRequestId: string, error: unknown): Promise<string> {
  if (isDefiniteEnvelopeRejection(error)) {
    await markSendFailed(signatureRequestId, error);
    return SEND_FAILED_MESSAGE;
  }
  await markSendUnconfirmed(signatureRequestId, error);
  return SEND_UNCONFIRMED_MESSAGE;
}

/**
 * A432 : avant toute nouvelle réservation, les demandes en échec du même
 * bail ou document (30 derniers jours, sans enveloppe) sont recherchées chez
 * DocuSign par leur référence de corrélation et rattachées si l'enveloppe
 * existe malgré tout (échecs antérieurs à cette correction, ou recherche
 * précédente trop précoce) : la réservation voit alors la demande en cours.
 * Lève une exception si DocuSign ne répond pas (l'appelant refuse l'envoi).
 * `readFailure` : une relecture a échoué parce que DocuSign refuse l'accès de
 * l'application ou que sa configuration est absente ou illisible (`refused`,
 * décisions « Deux libellés » et « Troisième libellé »), ou parce qu'il
 * refuse la lecture de l'enveloppe (`envelope`, décision « 403 par
 * enveloppe ») — message de la réservation.
 */
async function reconcilePriorFailedRequests(societyId: string, keys: string[]): Promise<{ readFailure: PriorReadFailure }> {
  let readFailure: PriorReadFailure = null;
  if (keys.length === 0) return { readFailure };
  // A557, décision du 16/12/2026 (« Interroger DocuSign ») : demandes dotées
  // d'une enveloppe mais restées CREATING / FAILED, lues chez DocuSign et
  // portées à leur vrai statut. DocuSign indisponible : rien ne change, la
  // réservation les voit et refuse le renvoi avec un message explicite ; le
  // clic n'est pas compté dans le recul des relectures.
  const attachedUnsent = await prisma.signatureRequest.findMany({
    where: {
      societyId,
      ...ATTACHED_UNSENT_WHERE,
      OR: keys.flatMap((key) => [{ leaseId: key }, { documentId: key }]),
    },
    select: {
      id: true,
      societyId: true,
      status: true,
      envelopeId: true,
      documentName: true,
      leaseId: true,
      statusCheckFailures: true,
      statusUnavailableSince: true,
    },
    take: 5,
  });
  for (const request of Array.isArray(attachedUnsent) ? attachedUnsent : []) {
    if (!request.envelopeId) continue;
    const check = await checkSignatureEnvelope({ ...request, envelopeId: request.envelopeId }, new Date(), { countFailure: false });
    if (check.kind === "read" && check.changed && check.next === "COMPLETED") {
      await archiveSignedDocument(request.id);
    }
    if (check.kind === "unavailable" && docuSignFailureNature(check.error) !== "sans_reponse") {
      readFailure = { kind: "refused", label: docuSignOutageLabel(check.error) };
    }
    if (check.kind === "envelope_error" && readFailure === null) readFailure = { kind: "envelope" };
  }
  const failed = await prisma.signatureRequest.findMany({
    where: {
      societyId,
      status: "FAILED",
      envelopeId: null,
      createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
      OR: keys.flatMap((key) => [{ leaseId: key }, { documentId: key }]),
    },
    select: { id: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  for (const request of Array.isArray(failed) ? failed : []) {
    await reconcileUnattachedSignatureRequest(request);
  }
  return { readFailure };
}

// ── Creer une demande de signature ────────────────────────────────

export async function createSignatureRequest(
  societyId: string,
  input: unknown
): Promise<ActionResult<{ id: string; signingUrl?: string; alreadyPending?: boolean; message?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });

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
      return { success: false, error: "Document introuvable ou placé dans la corbeille" };
    }

    // URL de retour limitée à l'application
    const safeReturnUrl = returnUrl ? resolveSameOriginReturnUrl(returnUrl) : null;
    if (returnUrl && !safeReturnUrl) {
      return { success: false, error: "URL de retour non autorisée" };
    }

    // clientUserId unique pour la signature embarquee
    const clientUserId = embedded ? randomUUID() : undefined;

    // 0. Envoi précédent perdu ? (A432)
    let prior: { readFailure: PriorReadFailure };
    try {
      prior = await reconcilePriorFailedRequests(societyId, documentId ? [documentId] : []);
    } catch (error) {
      console.error("[createSignatureRequest] vérification des envois précédents", error);
      return { success: false, error: priorSendCheckFailedMessage(error) };
    }

    // 1. Enregistrement local (CREATING) sous verrou du document
    const reserve = () =>
      reserveSignatureRequest({
        societyId,
        documentType,
        documentId,
        documentName,
        signerEmail,
        signerName,
        signerClientId: clientUserId,
        subject,
        message,
      }, { readFailure: prior.readFailure });
    let reservation = await reserve();
    if (reservation.kind === "deleted") return { success: false, error: DOCUMENT_DELETED_MESSAGE };
    if (reservation.kind === "existing" && reservation.unconfirmed) {
      // A432 (relecture) : un document hors bail n'a pas de bouton « Vérifier
      // auprès de DocuSign » ; la vérification est faite ici, au renvoi.
      let check: UnconfirmedCheck;
      try {
        check = await checkUnconfirmedRequest({ id: reservation.id, createdAt: reservation.unconfirmed.createdAt });
      } catch (error) {
        console.error("[createSignatureRequest] vérification de l'envoi non confirmé", error);
        return { success: false, error: priorSendCheckFailedMessage(error) };
      }
      if (check === "failed") {
        reservation = await reserve();
      } else {
        const pendingMessage = check === "attached" ? reservation.message : UNCONFIRMED_DOCUMENT_MESSAGE;
        return { success: true, data: { id: reservation.id, alreadyPending: true, message: pendingMessage } };
      }
    }
    if (reservation.kind === "existing") {
      return { success: true, data: { id: reservation.id, alreadyPending: true, message: reservation.message } };
    }
    if (reservation.kind === "stale") return { success: false, error: LEASE_VERSION_REPLACED_MESSAGE };
    if (reservation.kind === "deleted") return { success: false, error: DOCUMENT_DELETED_MESSAGE };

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
      const failureMessage = await handleEnvelopeSendError(reservation.id, error);
      revalidatePath("/baux");
      return { success: false, error: failureMessage };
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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });

    // Verifier que le plan autorise la signature electronique
    const featureCheck = await checkSignatureFeature(societyId);
    if (!featureCheck.allowed) return { success: false, error: featureCheck.message! };

    // Bail et document référencés : uniquement ceux de la société, hors
    // corbeille (audit A559 : un mandat supprimé restait envoyable).
    let lease: { id: string; tenantId: string; lotId: string; leaseFileStoragePath: string | null; leaseFileUrl?: string | null } | null = null;
    if (input.leaseId) {
      lease = await prisma.lease.findFirst({
        where: { id: input.leaseId, societyId, deletedAt: null },
        select: { id: true, tenantId: true, lotId: true, leaseFileStoragePath: true, leaseFileUrl: true },
      });
      if (!lease) return { success: false, error: "Bail introuvable ou placé dans la corbeille" };
    }
    let document: { id: string; storagePath: string | null } | null = null;
    if (input.documentId && input.documentId !== input.leaseId) {
      document = await prisma.document.findFirst({
        where: { id: input.documentId, societyId, deletedAt: null },
        select: { id: true, storagePath: true },
      });
      if (!document) return { success: false, error: "Document introuvable ou placé dans la corbeille" };
    }

    // Le serveur ne récupère JAMAIS une URL fournie par le client (SSRF) :
    // seul un fichier du stockage de la société est lu, via le client
    // Supabase serveur. L'URL transmise n'est qu'un moyen de désigner ce
    // fichier (chemin, /api/storage/view?path=…, URL Supabase du projet).
    //
    // A433 : pour un bail ou un document enregistré, c'est la version
    // courante relue en base qui est envoyée. Une URL de formulaire qui en
    // diffère (onglet ouvert avant un remplacement du PDF) est refusée.
    const documentCurrentPath = document?.storagePath ? extractSocietyStoragePath(document.storagePath, societyId) : null;
    const leaseCurrentPath = !document && lease ? currentLeaseFilePath(lease, societyId) : null;
    const currentPath = documentCurrentPath ?? leaseCurrentPath;

    let storagePath: string | null = null;
    let fallback: { id: string; path: string; parentId: string } | undefined;
    if (input.documentUrl?.startsWith("/api/storage/view?kind=") && lease && !document && input.documentType === "BAIL") {
      const params = new URL(input.documentUrl, "https://local.invalid").searchParams;
      const id = params.get("id");
      if (params.get("kind") === "document" && id && !leaseCurrentPath) {
        const selected = await referencedLeaseDocument(prisma, id, societyId, lease);
        if (!selected || input.documentUrl !== leaseFileReference("document", id, societyId, selected.path)) {
          return { success: false, error: DOCUMENT_VERSION_MISMATCH_MESSAGE };
        }
        fallback = selected;
        storagePath = selected.path;
      } else {
        if (!leaseCurrentPath || input.documentUrl !== leaseFileReference("lease", lease.id, societyId, leaseCurrentPath)) {
          return { success: false, error: LEASE_VERSION_REPLACED_MESSAGE };
        }
        storagePath = leaseCurrentPath;
      }
    } else if (input.documentUrl?.trim()) {
      storagePath = extractSocietyStoragePath(input.documentUrl, societyId);
      if (!storagePath) return { success: false, error: DOCUMENT_NON_AUTORISE };
      if (currentPath && storagePath !== currentPath) {
        return {
          success: false,
          error: documentCurrentPath ? DOCUMENT_VERSION_MISMATCH_MESSAGE : LEASE_VERSION_REPLACED_MESSAGE,
        };
      }
    } else {
      storagePath = currentPath;
      if (!storagePath) return { success: false, error: DOCUMENT_NON_AUTORISE };
    }

    // Envoi précédent perdu ? (A432) — avant le téléchargement.
    const keys = [...new Set([input.leaseId, fallback?.id ?? input.documentId].filter((k): k is string => Boolean(k)))];
    let prior: { readFailure: PriorReadFailure };
    try {
      prior = await reconcilePriorFailedRequests(societyId, keys);
    } catch (error) {
      console.error("[createSignatureRequestFromUrl] vérification des envois précédents", error);
      return { success: false, error: priorSendCheckFailedMessage(error) };
    }

    const file = await downloadSocietyStorageFile(storagePath, societyId);
    if (!file)
      return { success: false, error: "Impossible de recuperer le document" };

    const documentBase64 = file.buffer.toString("base64");

    // 1. Enregistrement local (CREATING) sous verrou du bail / document ;
    // version du PDF du bail relue sous verrou (A433), titulaire figé (A434).
    const reservation = await reserveSignatureRequest(
      {
        societyId,
        documentType: input.documentType as SignatureDocumentType,
        documentId: fallback?.id ?? input.documentId,
        leaseId: input.leaseId ?? null,
        documentName: input.documentName,
        signerEmail: input.signerEmail,
        signerName: input.signerName,
        subject: input.subject,
        message: input.message,
      },
      leaseCurrentPath || fallback
        ? { fallback, expectedLeaseFilePath: leaseCurrentPath, readFailure: prior.readFailure }
        : { readFailure: prior.readFailure }
    );
    if (reservation.kind === "existing") {
      return { success: true, data: { id: reservation.id, alreadyPending: true, message: reservation.message } };
    }
    if (reservation.kind === "stale") return { success: false, error: LEASE_VERSION_REPLACED_MESSAGE };
    if (reservation.kind === "deleted") return { success: false, error: DOCUMENT_DELETED_MESSAGE };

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
      const failureMessage = await handleEnvelopeSendError(reservation.id, error);
      revalidatePath("/baux");
      if (input.leaseId) revalidatePath(`/baux/${input.leaseId}`);
      return { success: false, error: failureMessage };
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
      details: {
        envelopeId,
        documentType: input.documentType,
        signerEmail: input.signerEmail,
        leaseId: input.leaseId,
        // Version effectivement soumise (A433) et titulaire visé (A434).
        sourceStoragePath: storagePath,
        tenantId: reservation.tenantId,
      },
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
  const context = await getOptionalSocietyActionContext(societyId, { module: "documents", permission: "read" });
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
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "read" });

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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });

    const record = await prisma.signatureRequest.findFirst({
      where: { id: signatureRequestId, societyId },
    });

    if (!record) return { success: false, error: "Demande introuvable" };
    if (["COMPLETED", "DECLINED", "VOIDED", "FAILED"].includes(record.status))
      return { success: false, error: "Cette demande ne peut plus etre annulee" };
    if (!record.envelopeId)
      return {
        success: false,
        error: "Envoi en cours ou à confirmer : utilisez « Vérifier auprès de DocuSign » avant d'annuler la demande",
      };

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

const SYNC_UNAVAILABLE_MESSAGE =
  "DocuSign ne répond pas pour le moment : rien n'a changé, la demande reste bloquante et sera vérifiée de nouveau automatiquement. Réessayez plus tard.";

/** Décisions « Deux libellés » et « Troisième libellé » : réponse du bouton en panne générale. */
function syncUnavailableMessage(error: unknown): string {
  if (docuSignFailureNature(error) === "sans_reponse") return SYNC_UNAVAILABLE_MESSAGE;
  return `${docuSignOutageLabel(error)}. Rien n'a changé : la demande reste bloquante.`;
}

/** Décision « Erreur ordinaire » : recherche d'un envoi sans enveloppe refusée. */
const SYNC_SEARCH_REFUSED_MESSAGE =
  "DocuSign refuse la recherche de cet envoi : rien n'a changé, la demande reste bloquante. Vérifiez dans DocuSign ou contactez le support.";

const SYNC_REFUSED_MESSAGE =
  "DocuSign a refusé la lecture de cette enveloppe : rien n'a changé. Réessayez plus tard ; si le refus persiste, contactez le support.";

export async function syncSignatureStatus(
  societyId: string,
  signatureRequestId: string
): Promise<ActionResult<{ status: string }>> {
  try {
    // Écrit FAILED et archive le PDF signé : même rôle que
    // retrieveSignedDocument (relecture adverse A432).
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });

    const record = await prisma.signatureRequest.findFirst({
      where: { id: signatureRequestId, societyId },
    });
    if (!record) return { success: false, error: "Demande introuvable" };

    let envelopeId = record.envelopeId;
    if (!envelopeId) {
      // Envoi interrompu : l'enveloppe a peut-être été créée malgré tout.
      envelopeId = await reconcileUnattachedSignatureRequest(record);
      if (!envelopeId) {
        // A432 : rien chez DocuSign 15 min après la réservation → échec
        // certain, la demande devient renvoyable.
        if (record.status === "CREATING" && record.createdAt.getTime() < Date.now() - CREATING_STALE_MS) {
          await failUnfoundCreatingRequest(record.id);
          revalidatePath("/baux");
          if (record.leaseId) revalidatePath(`/baux/${record.leaseId}`);
          return { success: true, data: { status: "FAILED" } };
        }
        return { success: true, data: { status: record.status } };
      }
    }

    // Décisions du 16/12/2026 : lecture de l'enveloppe (un envoi incertain
    // prend son vrai statut), enveloppe introuvable confirmée → demande
    // débloquée. Une lecture réussie ou une transition remet le suivi
    // automatique à zéro (relance une vérification abandonnée, A558).
    const current = await prisma.signatureRequest.findUnique({
      where: { id: record.id },
      select: { status: true, statusCheckFailures: true, statusUnavailableSince: true },
    });
    const check = await checkSignatureEnvelope(
      {
        id: record.id,
        societyId: record.societyId,
        status: current?.status ?? record.status,
        envelopeId,
        documentName: record.documentName,
        leaseId: record.leaseId,
        statusCheckFailures: current?.statusCheckFailures ?? record.statusCheckFailures,
        statusUnavailableSince: current ? current.statusUnavailableSince : record.statusUnavailableSince,
      },
      new Date(),
      { countFailure: false }
    );
    if (check.kind === "unavailable") {
      console.error("[syncSignatureStatus] DocuSign indisponible", check.error);
      return {
        success: false,
        error: syncUnavailableMessage(check.error),
      };
    }
    if (check.kind === "envelope_error") {
      console.error("[syncSignatureStatus] lecture refusée", check.error);
      return { success: false, error: SYNC_REFUSED_MESSAGE };
    }

    const updated = await prisma.signatureRequest.findUnique({
      where: { id: record.id },
      select: { status: true, signedDocumentId: true },
    });
    const newStatus = updated?.status ?? record.status;
    if (newStatus === "COMPLETED" && !updated?.signedDocumentId) {
      await archiveSignedDocument(record.id);
    }
    if (newStatus !== record.status) {
      revalidatePath("/baux");
      if (record.leaseId) revalidatePath(`/baux/${record.leaseId}`);
    }

    return { success: true, data: { status: newStatus } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[syncSignatureStatus]", error);
    // Recherche d'un envoi sans enveloppe en échec : même libellé que la
    // relecture (décision « Deux libellés »).
    if (isDocuSignUnavailableError(error)) return { success: false, error: syncUnavailableMessage(error) };
    if (isDocuSignSearchRefusal(error)) return { success: false, error: SYNC_SEARCH_REFUSED_MESSAGE };
    return { success: false, error: "Erreur lors de la synchronisation" };
  }
}

// ── Récupérer le document signé (reprise manuelle de l'archivage) ──

export async function retrieveSignedDocument(
  societyId: string,
  signatureRequestId: string
): Promise<ActionResult<{ documentId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "read" });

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
