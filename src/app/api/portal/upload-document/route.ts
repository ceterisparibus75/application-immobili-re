import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getPortalSession } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { reportError } from "@/lib/non-blocking-log";
import { notifyRecipientsOnce } from "@/lib/notifications-internal";
import { runAfterResponse } from "@/lib/after-response";
import {
  isAiSupportedDocumentMimeType,
  validateDocumentUploadMetadata,
  verifyDocumentMagicBytes,
} from "@/lib/document-upload-security";
import {
  PORTAL_DOCUMENT_CATEGORY,
  portalDocumentNotificationLink,
  portalUploadStoragePath,
} from "@/lib/portal-uploaded-documents";

export const maxDuration = 60;

const PORTAL_ALLOWED_MIME_TYPES = new Set(["application/pdf", "image/jpeg", "image/png"]);

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

/**
 * Dépôt d'un document par le locataire depuis son portail (A216, A217 — 17/12/2026).
 *
 * Le dépôt n'est réussi que si le fichier est dans le stockage ET que sa fiche
 * `Document` existe (catégorie « Transmis par le locataire », rattachée au
 * locataire de la session et à son bail en cours s'il est unique) : la réponse
 * 201 porte alors `data.document.id`. Tout échec renvoie une erreur avec un message ;
 * si la fiche ne peut pas être créée, le fichier déposé est retiré du stockage.
 * Les gestionnaires de la société sont ensuite notifiés (`notifyRecipientsOnce`,
 * une notification par document et par destinataire) ; un échec de notification
 * ne remet pas en cause le dépôt enregistré.
 */
export async function POST(request: NextRequest) {
  const session = await getPortalSession();
  if (!session) {
    return errorResponse(401, "UNAUTHORIZED", "Non authentifié");
  }

  const formData = await request.formData();
  const file = formData.get("file") as File | null;

  if (!file) {
    return errorResponse(400, "BAD_REQUEST", "Aucun fichier fourni");
  }

  const maxSize = 10 * 1024 * 1024; // 10 Mo
  if (file.size > maxSize) {
    return errorResponse(400, "BAD_REQUEST", "Le fichier dépasse 10 Mo");
  }

  const metadataValidation = validateDocumentUploadMetadata({
    fileName: file.name,
    fileSize: file.size,
    mimeType: file.type,
  });
  if (!metadataValidation.ok || !PORTAL_ALLOWED_MIME_TYPES.has(metadataValidation.mimeType)) {
    return errorResponse(400, "BAD_REQUEST", "Format non autorisé");
  }
  const mimeType = metadataValidation.mimeType;

  const headerBytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (!verifyDocumentMagicBytes(headerBytes, mimeType)) {
    return errorResponse(400, "BAD_REQUEST", "Le contenu du fichier ne correspond pas au format déclaré");
  }

  // Locataire de la session (tenantId du JWT) : actif, non supprimé, accès portail
  // non révoqué et email de session toujours habilité — jamais de recherche par email.
  const portal = await resolvePortalTenant(session);
  if (!portal) {
    return errorResponse(404, "NOT_FOUND", "Locataire introuvable");
  }
  const { tenantId, societyId } = portal;

  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return errorResponse(
      503,
      "STORAGE_UNAVAILABLE",
      "Le stockage des documents est indisponible : le document n'a pas été envoyé. Réessayez plus tard."
    );
  }
  const bucket = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY).storage.from(
    env.SUPABASE_STORAGE_BUCKET ?? "documents"
  );

  const storagePath = portalUploadStoragePath(societyId, tenantId, file.name);
  const fileBuffer = Buffer.from(await file.arrayBuffer());
  const { error: uploadError } = await bucket.upload(storagePath, fileBuffer, { contentType: mimeType, upsert: false });
  if (uploadError) {
    reportError("portal/upload-document.storage", uploadError, { tenantId });
    return errorResponse(
      502,
      "STORAGE_ERROR",
      "Le document n'a pas pu être enregistré. Réessayez dans quelques instants."
    );
  }

  // Bail en cours du locataire : rattachement seulement s'il est unique (sinon le
  // gestionnaire classe le document, qui reste rattaché au locataire).
  let documentId: string;
  try {
    const leases = await prisma.lease.findMany({
      where: { tenantId, societyId, deletedAt: null, status: "EN_COURS" },
      select: { id: true, lotId: true },
      take: 2,
    });
    const lease = leases.length === 1 ? leases[0] : null;
    documentId = await prisma.$transaction(async tx => {
    const doc = await tx.document.create({
      data: {
        societyId,
        tenantId,
        leaseId: lease?.id ?? null,
        lotId: lease?.lotId ?? null,
        fileName: file.name,
        // Chemin brut : la consultation relit le fichier (jamais d'URL signée enregistrée).
        fileUrl: storagePath,
        storagePath,
        fileSize: file.size,
        mimeType,
        category: PORTAL_DOCUMENT_CATEGORY,
        description: "Transmis par le locataire depuis son espace",
        aiStatus: isAiSupportedDocumentMimeType(mimeType) ? "pending" : null,
      },
      select: { id: true },
    });
    const email = portal.email.trim().toLowerCase();
    if (!email) throw new Error("Session portail incomplète");
    await tx.portalDocumentGrant.create({ data: {
      societyId, tenantId, email, documentId: doc.id, versionId: doc.id,
      grantedAt: new Date(), evidenceId: "PORTAL_UPLOAD:" + doc.id,
    } });
    await tx.auditLog.create({ data: { societyId, action: "CREATE", entity: "PortalDocumentGrant",
      entityId: doc.id, details: { tenantId, reason: "PORTAL_UPLOAD", versionId: doc.id } } });
    return doc.id;
    });
  } catch (error) {
    reportError("portal/upload-document.save", error, { tenantId });
    // Aucune fiche : le fichier ne doit pas rester orphelin dans le stockage.
    const removal = await bucket.remove([storagePath]).catch((e: unknown) => ({ error: e }));
    if (removal.error) reportError("portal/upload-document.cleanup", removal.error, { tenantId, storagePath });
    return errorResponse(
      500,
      "SAVE_ERROR",
      "Le document n'a pas pu être enregistré. Réessayez dans quelques instants."
    );
  }

  try {
    const [tenant, managers] = await Promise.all([
      prisma.tenant.findFirst({
        where: { id: tenantId, societyId },
        select: { entityType: true, companyName: true, firstName: true, lastName: true },
      }),
      prisma.userSociety.findMany({
        where: { societyId, role: { in: ["ADMIN_SOCIETE", "GESTIONNAIRE"] } },
        select: { userId: true },
      }),
    ]);
    const tenantName =
      tenant?.entityType === "PERSONNE_MORALE"
        ? (tenant.companyName ?? "Un locataire")
        : `${tenant?.firstName ?? ""} ${tenant?.lastName ?? ""}`.trim() || "Un locataire";
    await notifyRecipientsOnce({
      societyId,
      userIds: managers.map((m) => m.userId),
      type: "DOCUMENT_RECEIVED",
      title: "Document transmis par un locataire",
      message: `${tenantName} a déposé « ${file.name} » depuis son espace locataire.`,
      link: portalDocumentNotificationLink(tenantId, documentId),
      since: new Date(0),
    });
  } catch (error) {
    reportError("portal/upload-document.notify", error, { tenantId, documentId });
  }

  // Lecture IA en arrière-plan (même circuit que le dépôt du gestionnaire, quota de la société).
  if (isAiSupportedDocumentMimeType(mimeType)) {
    const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
    runAfterResponse("portal/upload-document.analyze", () =>
      fetch(`${baseUrl}/api/documents/${documentId}/analyze`, {
        method: "POST",
        headers: { "x-cron-secret": env.CRON_SECRET ?? "" },
      })
    );
  }

  return NextResponse.json(
    { data: { document: { id: documentId }, fileName: file.name } },
    { status: 201 }
  );
}
