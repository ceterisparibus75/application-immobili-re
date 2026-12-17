"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { z } from "zod";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { isSocietyStoragePath, storageViewUrl } from "@/lib/society-storage-path";
import { aiReadingResetData } from "@/lib/document-ai-retry";
import { DOCUMENT_AI_READING_FAILED, runDocumentAiReading } from "@/lib/document-ai-reading";
import { scheduleDocumentAiReading } from "@/lib/document-ai-trigger";
import { isAiSupportedDocumentMimeType } from "@/lib/document-upload-security";

const updateDocumentSchema = z.object({
  category: z.string().min(1, "Catégorie requise"),
  description: z.string().max(500, "Description trop longue").optional().nullable(),
  expiresAt: z.string().optional().nullable(),
  userTags: z.array(z.string().max(50)).max(20).optional(),
});

type DocumentListFilters = {
  buildingId?: string;
  lotId?: string;
  leaseId?: string;
  tenantId?: string;
  category?: string;
};

export async function getDocuments(societyId: string, filters?: DocumentListFilters) {
  const context = await getOptionalSocietyActionContext(societyId);
  if (!context) return [];
  return findSocietyDocuments(societyId, filters);
}

/**
 * Relecture de la liste par la GED après une action (revue R13 du 16/12/2026) :
 * contrairement à `getDocuments` (qui renvoie [] sans accès, pour la page), un
 * accès refusé ou une session expirée est un échec explicite, affiché à l'écran
 * — la liste n'est jamais vidée en silence.
 */
export async function reloadDocuments(
  societyId: string,
  filters?: DocumentListFilters
): Promise<ActionResult<Awaited<ReturnType<typeof findSocietyDocuments>>>> {
  try {
    const context = await getOptionalSocietyActionContext(societyId);
    if (!context) return { success: false, error: "Accès refusé ou session expirée. Rechargez la page." };
    return { success: true, data: await findSocietyDocuments(societyId, filters) };
  } catch (error) {
    console.error("[reloadDocuments]", error);
    return { success: false, error: "Erreur lors de la lecture des documents" };
  }
}

async function findSocietyDocuments(societyId: string, filters?: DocumentListFilters) {
  return prisma.document.findMany({
    // Recherche sur serveur (décision du 16/12/2026) : le texte extrait (jusqu'à
    // 100 000 caractères par document) et les métadonnées IA ne partent plus vers
    // la page ; la recherche dans le contenu passe par GET /api/documents/search.
    omit: { fullText: true, aiMetadata: true },
    where: {
      societyId,
      deletedAt: null,
      versionOf: null, // only show top-level documents (not sub-versions)
      ...(filters?.buildingId ? { buildingId: filters.buildingId } : {}),
      ...(filters?.lotId ? { lotId: filters.lotId } : {}),
      ...(filters?.leaseId ? { leaseId: filters.leaseId } : {}),
      ...(filters?.tenantId ? { tenantId: filters.tenantId } : {}),
      ...(filters?.category ? { category: filters.category } : {}),
    },
    include: {
      building: { select: { id: true, name: true, city: true } },
      lot: { select: { id: true, number: true, building: { select: { name: true } } } },
      lease: {
        select: {
          id: true,
          lot: { select: { number: true, building: { select: { name: true } } } },
          tenant: { select: { firstName: true, lastName: true, companyName: true, entityType: true } },
        },
      },
      tenant: { select: { id: true, firstName: true, lastName: true, companyName: true, entityType: true } },
      versions: {
        // societyId : défense en profondeur (revue R13), une version suit la société de son parent.
        where: { deletedAt: null, societyId },
        orderBy: { versionNumber: "desc" },
        // Lecture IA de chaque version (A547) : la fiche affiche celle de la version « Actuel ».
        select: {
          id: true, fileName: true, versionNumber: true, createdAt: true, fileUrl: true, storagePath: true, mimeType: true,
          fileSize: true, aiSummary: true, aiTags: true, aiStatus: true, aiRetryCount: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function updateDocument(
  societyId: string,
  documentId: string,
  input: { category: string; description?: string | null; expiresAt?: string | null; userTags?: string[] }
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = updateDocumentSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const doc = await prisma.document.findFirst({ where: { id: documentId, societyId, deletedAt: null } });
    if (!doc) return { success: false, error: "Document introuvable" };

    // Écriture conditionnée à la société et à l'absence de suppression (revue R13) :
    // un document supprimé entre la lecture et l'écriture n'est pas modifié.
    const written = await prisma.document.updateMany({
      where: { id: documentId, societyId, deletedAt: null },
      data: {
        category: parsed.data.category,
        description: parsed.data.description ?? null,
        expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
        userTags: parsed.data.userTags ?? [],
      },
    });
    if (written.count === 0) return { success: false, error: "Document introuvable" };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Document",
      entityId: documentId,
      details: { category: parsed.data.category, description: parsed.data.description, userTags: parsed.data.userTags },
    });

    revalidatePath("/documents");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateDocument]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function deleteDocument(societyId: string, documentId: string): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const doc = await prisma.document.findFirst({ where: { id: documentId, societyId, deletedAt: null } });
    if (!doc) return { success: false, error: "Document introuvable" };

    const written = await prisma.document.updateMany({
      where: { id: documentId, societyId, deletedAt: null },
      data: { deletedAt: new Date(), deletedBy: context.userId, archivedReason: "Suppression utilisateur" },
    });
    if (written.count === 0) return { success: false, error: "Document introuvable" };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Document",
      entityId: documentId,
      details: { fileName: doc.fileName, category: doc.category },
    });

    revalidatePath("/documents");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteDocument]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

export async function createDocumentVersion(
  societyId: string,
  parentDocumentId: string,
  // fileUrl : ignoré (dérivé de storagePath), conservé pour compatibilité d'appel.
  input: { fileName: string; fileUrl?: string; storagePath: string; fileSize?: number; mimeType?: string }
): Promise<ActionResult<{ id: string; versionNumber: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    // Le fichier doit avoir été déposé sous documents/<societyId>/… ; l'URL est
    // dérivée du chemin (jamais reprise du client) et passe par le contrôle
    // d'accès de /api/storage/view.
    if (!isSocietyStoragePath(input.storagePath, "documents", societyId)) {
      return { success: false, error: "Chemin de fichier invalide" };
    }
    const fileUrl = storageViewUrl(input.storagePath);

    const parent = await prisma.document.findFirst({
      where: { id: parentDocumentId, societyId, deletedAt: null, versionOf: null },
      include: { versions: { orderBy: { versionNumber: "desc" }, take: 1 } },
    });
    if (!parent) return { success: false, error: "Document parent introuvable" };

    const latestVersion = parent.versions[0]?.versionNumber ?? parent.versionNumber;
    const nextVersion = latestVersion + 1;

    const version = await prisma.document.create({
      data: {
        societyId,
        versionOf: parentDocumentId,
        versionNumber: nextVersion,
        fileName: input.fileName,
        fileUrl,
        storagePath: input.storagePath,
        fileSize: input.fileSize ?? null,
        mimeType: input.mimeType ?? null,
        category: parent.category,
        description: parent.description,
        buildingId: parent.buildingId,
        lotId: parent.lotId,
        leaseId: parent.leaseId,
        tenantId: parent.tenantId,
        aiStatus: isAiSupportedDocumentMimeType(input.mimeType) ? "pending" : null,
      },
    });
    // Analyse automatique de chaque nouvelle version (décision du 16/12/2026).
    if (version.aiStatus === "pending") scheduleDocumentAiReading(version.id, "createDocumentVersion.analyze");

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Document",
      entityId: version.id,
      details: { type: "version", parentId: parentDocumentId, versionNumber: nextVersion, fileName: input.fileName },
    });

    revalidatePath("/documents");
    return { success: true, data: { id: version.id, versionNumber: nextVersion } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createDocumentVersion]", error);
    return { success: false, error: "Erreur lors de la création de la version" };
  }
}

/**
 * Bouton « Relancer la lecture » (document en erreur) : remet le compteur
 * d'essais à 0, puis relance aussitôt la lecture IA. Un nouvel échec repart
 * de 1 et la tâche horaire reprend ses 3 essais.
 */
export async function relaunchDocumentAiReading(
  societyId: string,
  documentId: string
): Promise<ActionResult<{ summary: string; tags: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const doc = await prisma.document.findFirst({
      where: { id: documentId, societyId, deletedAt: null },
      select: { id: true, fileName: true, aiStatus: true, aiRetryCount: true },
    });
    if (!doc) return { success: false, error: "Document introuvable" };
    if (doc.aiStatus !== "error") {
      return { success: false, error: "Seule une lecture en erreur peut être relancée" };
    }

    await prisma.document.update({ where: { id: doc.id }, data: aiReadingResetData() });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Document",
      entityId: doc.id,
      details: { event: "RELAUNCH_AI_READING", fileName: doc.fileName, previousRetryCount: doc.aiRetryCount },
    });

    const result = await runDocumentAiReading(doc.id, societyId);
    revalidatePath("/documents");
    if (!result.ok) {
      return {
        success: false,
        error:
          result.error === DOCUMENT_AI_READING_FAILED
            ? "La lecture a encore échoué. Vérifiez que le fichier est lisible (PDF ou image non protégés), puis réessayez."
            : result.error,
      };
    }
    return { success: true, data: { summary: result.summary, tags: result.tags } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[relaunchDocumentAiReading]", error);
    return { success: false, error: "Erreur lors de la relance de la lecture" };
  }
}

export async function bulkUpdateCategory(
  societyId: string,
  documentIds: string[],
  category: string
): Promise<ActionResult<{ updated: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    if (!documentIds.length) return { success: false, error: "Aucun document sélectionné" };
    if (!category) return { success: false, error: "Catégorie requise" };

    const result = await prisma.document.updateMany({
      where: { id: { in: documentIds }, societyId, deletedAt: null },
      data: { category },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Document",
      entityId: documentIds[0],
      details: { type: "bulk_category", category, count: result.count },
    });

    revalidatePath("/documents");
    return { success: true, data: { updated: result.count } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[bulkUpdateCategory]", error);
    return { success: false, error: "Erreur lors de la mise à jour groupée" };
  }
}

export async function getExpiringDocuments(societyId: string, days = 30) {
  const context = await getOptionalSocietyActionContext(societyId);
  if (!context) return { expired: [], expiringSoon: [] };

  const now = new Date();
  const future = new Date(now.getTime() + days * 24 * 3600 * 1000);

  const [expired, expiringSoon] = await Promise.all([
    prisma.document.findMany({
      where: { societyId, deletedAt: null, versionOf: null, expiresAt: { lt: now } },
      include: { building: { select: { name: true } } },
      orderBy: { expiresAt: "asc" },
    }),
    prisma.document.findMany({
      where: { societyId, deletedAt: null, versionOf: null, expiresAt: { gte: now, lte: future } },
      include: { building: { select: { name: true } } },
      orderBy: { expiresAt: "asc" },
    }),
  ]);

  return { expired, expiringSoon };
}