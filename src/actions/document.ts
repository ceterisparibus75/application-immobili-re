"use server";

import { cookies } from "next/headers";
import { ACTIVE_SOCIETY_COOKIE } from "@/lib/active-society-cookie";

import { incompatibleCategory } from "@/lib/document-classification";
import { documentLink } from "@/lib/society-storage";

import { isDocumentCategory } from "@/lib/document-categories";
import { isBankDocument, bankRelations, bankSelection } from "@/lib/bank-document";
import { prisma } from "@/lib/prisma";
import { hasUnconfirmedSignatureSend, TRASH_BLOCKED_BY_SIGNATURE_MESSAGE } from "@/lib/signature-transitions";
import type { Prisma } from "@/generated/prisma/client";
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
import { aiReadingResetData } from "@/lib/document-ai-retry";
import { DOCUMENT_AI_READING_FAILED, runDocumentAiReading } from "@/lib/document-ai-reading";

const documentEditFieldsSchema = z.object({
  category: z.string().min(1, "Catégorie requise").refine(isDocumentCategory, "Catégorie inconnue").optional(),
  description: z.string().max(500, "Description trop longue").optional().nullable(),
  expiresAt: z.string().optional().nullable(),
  userTags: z.array(z.string().max(50)).max(20).optional(),
});

const updateDocumentSchema = documentEditFieldsSchema.extend({
  /**
   * Contrôle de concurrence facultatif (revue R15) : valeurs que l'écran tenait
   * pour à jour, pour chaque champ envoyé. Si l'un d'eux a changé en base
   * entre-temps (autre utilisateur, recatégorisation groupée…), rien n'est écrit.
   * Sans bornes de longueur (revue R17, I1) : une valeur historique plus longue
   * que les limites de saisie (description de plus de 500 caractères déposée par
   * une ancienne route) doit pouvoir être remplacée. Les bornes ne valent que pour
   * les nouvelles valeurs.
   */
  expected: z.object({
    category: z.string().optional(),
    description: z.string().optional().nullable(),
    expiresAt: z.string().optional().nullable(),
    userTags: z.array(z.string()).optional(),
  }).optional(),
});

type DocumentEditInput = z.infer<typeof documentEditFieldsSchema>;

const DOCUMENT_EDIT_FIELD_LABELS: Record<keyof DocumentEditInput, string> = {
  category: "catégorie",
  description: "description",
  expiresAt: "date d'expiration",
  userTags: "tags",
};

/** Valeurs Prisma des seuls champs fournis (mise à jour partielle). */
function documentEditData(fields: DocumentEditInput) {
  const data: { category?: string; description?: string | null; expiresAt?: Date | null; userTags?: string[] } = {};
  if (fields.category !== undefined) data.category = fields.category;
  if (fields.description !== undefined) data.description = fields.description || null;
  if (fields.expiresAt !== undefined) data.expiresAt = fields.expiresAt ? new Date(fields.expiresAt) : null;
  if (fields.userTags !== undefined) data.userTags = fields.userTags;
  return data;
}

/**
 * Conditions d'écriture : chaque valeur attendue doit être encore celle de la base.
 * Valeurs vides (revue R17, B1) : les colonnes `category`, `description` et
 * `userTags` sont nullables et les routes de dépôt ne les renseignent pas toujours ;
 * Prisma lit `userTags` NULL comme [] et l'écran affiche « autre » pour une
 * catégorie NULL. Une valeur attendue vide accepte donc NULL : tags [] → NULL ou
 * tableau vide, catégorie « autre » → NULL ou « autre », description vide → NULL
 * ou chaîne vide.
 */
function documentExpectedWhere(expected: z.infer<typeof updateDocumentSchema>["expected"]) {
  if (!expected) return {};
  const values = documentEditData(expected);
  const and: Prisma.DocumentWhereInput[] = [];
  if (values.category !== undefined) {
    and.push(values.category === "autre" ? { OR: [{ category: null }, { category: "autre" }] } : { category: values.category });
  }
  if (values.description !== undefined) {
    and.push(values.description === null ? { OR: [{ description: null }, { description: "" }] } : { description: values.description });
  }
  if (values.expiresAt !== undefined) and.push({ expiresAt: values.expiresAt });
  if (values.userTags !== undefined) {
    and.push(values.userTags.length === 0
      ? { OR: [{ userTags: { equals: null } }, { userTags: { isEmpty: true } }] }
      : { userTags: { equals: values.userTags } });
  }
  return and.length > 0 ? { AND: and } : {};
}

type DocumentListFilters = {
  buildingId?: string;
  lotId?: string;
  leaseId?: string;
  tenantId?: string;
  category?: string;
};

async function isCurrentSociety(societyId: string) {
  return !!societyId && (await cookies()).get(ACTIVE_SOCIETY_COOKIE)?.value === societyId;
}

export async function getDocuments(societyId: string, filters?: DocumentListFilters) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "documents", permission: "read" });
  if (!context) return [];
  return findSocietyDocuments(societyId, context.userId, filters);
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
    const context = await getOptionalSocietyActionContext(societyId, { module: "documents", permission: "read" });
    if (!context) return { success: false, error: "Accès refusé ou session expirée. Rechargez la page." };
    if (!(await isCurrentSociety(societyId))) return { success: false, error: "La société active a changé. Rechargez les documents." };
    return { success: true, data: await findSocietyDocuments(societyId, context.userId, filters) };
  } catch (error) {
    console.error("[reloadDocuments]", error);
    return { success: false, error: "Erreur lors de la lecture des documents" };
  }
}

async function findSocietyDocuments(societyId: string, userId: string, filters?: DocumentListFilters) {
  const docs = await prisma.document.findMany({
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
      syndicEvidence: { select: { kind: true } },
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
          id: true, fileName: true, category: true, userTags: true, versionNumber: true, createdAt: true, fileUrl: true, storagePath: true, mimeType: true,
          fileSize: true, aiSummary: true, bankRestricted: true, aiTags: true, aiStatus: true, aiRetryCount: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  const admin = docs.some(isBankDocument) ? await getOptionalSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "documents", permission: "read" }) : null;
  const visible = (admin?.userId === userId ? docs : docs.filter(doc => !isBankDocument(doc))).map(doc => ({
    ...doc, fileUrl: documentLink(societyId, doc.storagePath, doc.fileUrl),
    versions: doc.versions?.map(v => ({ ...v, fileUrl: documentLink(societyId, v.storagePath, v.fileUrl) })),
  }));
  const manager = await getOptionalSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "read" });
  if (manager?.userId === userId) {
    if (!visible.some(d => d.storagePath?.startsWith(`documents/${societyId}/charges/`))) return visible;
    const rows = await prisma.charge.findMany({
      where: { societyId, OR: [{ invoiceUrl: { startsWith: "/documents?documentId=" } }, { extraInvoiceUrls: { isEmpty: false } }] },
      select: { id: true, description: true, amount: true, invoiceUrl: true, extraInvoiceUrls: true, building: { select: { name: true } } },
    });
    const byLink = new Map<string, typeof rows>();
    for (const row of rows) {
      for (const url of [row.invoiceUrl, ...(row.extraInvoiceUrls ?? [])]) {
        if (!url?.startsWith("/documents?documentId=")) continue;
        const list = byLink.get(url) ?? [];
        list.push({ ...row, invoiceUrl: url, extraInvoiceUrls: [] });
        byLink.set(url, list);
      }
    }
    return visible.map(d => ({ ...d, linkedCharges: byLink.get("/documents?documentId=" + d.id) }));
  }
  return visible.map(doc => ({
    ...doc, aiSummary: null, aiTags: [] as string[],
    versions: doc.versions?.map(v => ({ ...v, aiSummary: null, aiTags: [] as string[] })),
  }));
}

export async function updateDocument(
  societyId: string,
  documentId: string,
  input: DocumentEditInput & { expected?: DocumentEditInput }
): Promise<ActionResult<{ conflict?: true }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
    if (!(await isCurrentSociety(societyId))) return { success: false, error: "La société active a changé. Rechargez les documents." };

    const parsed = updateDocumentSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    // Mise à jour partielle (revue R15) : seuls les champs fournis sont écrits.
    const { expected, ...fields } = parsed.data;
    const data = documentEditData(fields);
    if (Object.keys(data).length === 0) return { success: false, error: "Aucune modification à enregistrer" };

    const doc = await prisma.document.findFirst({ where: { id: documentId, societyId, deletedAt: null }, include: bankRelations });
    if (!doc) return { success: false, error: "Document introuvable" };

    if (isBankDocument(doc) || isBankDocument(data)) await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "documents", permission: "write" });
    const issue = incompatibleCategory({ fileName: doc.fileName, category: data.category });
    if (issue) return { success: false, error: issue };
    // Écriture conditionnée à la société, à l'absence de suppression (revue R13)
    // et, si fournies, aux valeurs attendues (revue R15) : un seul ordre SQL.
    const written = await prisma.document.updateMany({
      where: { id: documentId, societyId, deletedAt: null, ...documentExpectedWhere(expected) },
      data,
    });
    if (written.count === 0) {
      const current = expected
        ? await prisma.document.findFirst({ where: { id: documentId, societyId, deletedAt: null } })
        : null;
      if (!current) return { success: false, error: "Document introuvable" };
      const changed = (Object.keys(documentEditData(expected!)) as Array<keyof DocumentEditInput>)
        .map((key) => DOCUMENT_EDIT_FIELD_LABELS[key]);
      return {
        success: false,
        data: { conflict: true },
        error: `Ce document a été modifié par ailleurs depuis l'ouverture de la fiche (champs concernés : ${changed.join(", ")}). Rien n'a été enregistré : rechargez la page pour voir les valeurs à jour, puis refaites votre modification.`,
      };
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Document",
      entityId: documentId,
      details: { ...fields },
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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "delete" });
    if (!(await isCurrentSociety(societyId))) return { success: false, error: "La société active a changé. Rechargez les documents." };

    const doc = await prisma.document.findFirst({ where: { id: documentId, societyId, deletedAt: null }, include: bankRelations });
    if (doc && isBankDocument(doc)) await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "documents", permission: "delete" });
    if (!doc) return { success: false, error: "Document introuvable" };

    // Relecture R13 : refus si un envoi en signature attend la confirmation de
    // DocuSign, contrôlé sous le verrou de ligne pris aussi par la réservation.
    // Écriture conditionnée (A545) : un document supprimé entre-temps n'est pas
    // réécrit et la suppression est annoncée introuvable.
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${documentId} AND "societyId" = ${societyId} FOR NO KEY UPDATE`;
      if(await tx.syndicEvidence.findFirst({where:{societyId,documentId},select:{documentId:true}})) return "statement" as const;
      if (await tx.thirdPartyStatement.findFirst({where:{societyId,documentId},select:{id:true}}))return "statement" as const;
      if (await tx.charge.findFirst({ where: { societyId, OR: [{ invoiceUrl: "/documents?documentId=" + documentId }, { extraInvoiceUrls: { has: "/documents?documentId=" + documentId } }] }, select: { id: true } })) return "linked" as const;
      if (await hasUnconfirmedSignatureSend(tx, { documentId })) return "blocked" as const;
      const written = await tx.document.updateMany({
        where: { id: documentId, societyId, deletedAt: null },
        data: { deletedAt: new Date(), deletedBy: context.userId, archivedReason: "Suppression utilisateur" },
      });
      return written.count === 0 ? ("missing" as const) : ("deleted" as const);
    });
    if (outcome === "statement") return {success:false,error:"Cette pièce justifie un relevé de tiers et doit être conservée."};
    if (outcome === "linked") return { success: false, error: "Cette facture originale est liée à des charges et doit être conservée." };
    if (outcome === "blocked") return { success: false, error: TRASH_BLOCKED_BY_SIGNATURE_MESSAGE };
    if (outcome === "missing") return { success: false, error: "Document introuvable" };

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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
    if (!(await isCurrentSociety(societyId))) return { success: false, error: "La société active a changé. Rechargez les documents." };

    const doc = await prisma.document.findFirst({
      where: { id: documentId, societyId, deletedAt: null },
      select: { id: true, ...bankSelection, aiStatus: true, aiRetryCount: true },
    });
    if (!doc) return { success: false, error: "Document introuvable" };
    if (isBankDocument(doc)) await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "documents", permission: "write" });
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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
    if (!(await isCurrentSociety(societyId))) return { success: false, error: "La société active a changé. Rechargez les documents." };
    if (!documentIds.length) return { success: false, error: "Aucun document sélectionné" };
    if (!category) return { success: false, error: "Catégorie requise" };

    if (!isDocumentCategory(category)) return { success: false, error: "Catégorie inconnue" };
    const where = { id: { in: documentIds }, societyId, deletedAt: null };
    const documents = await prisma.document.findMany({ where, select: bankSelection });
    if (isBankDocument({ category }) || documents.some(isBankDocument)) {
      await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "documents", permission: "write" });
    }
    for (const doc of documents) {
      const issue = incompatibleCategory({ fileName: doc.fileName, category });
      if (issue) return { success: false, error: issue };
    }
    const result = await prisma.document.updateMany({
      where,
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
  const context = await getOptionalSocietyActionContext(societyId, { module: "documents", permission: "read" });
  if (!context) return { expired: [], expiringSoon: [] };

  const now = new Date();
  const future = new Date(now.getTime() + days * 24 * 3600 * 1000);

  const [expired, expiringSoon] = await Promise.all([
    prisma.document.findMany({
      where: { societyId, deletedAt: null, versionOf: null, expiresAt: { lt: now } },
      omit: { fileUrl: true, fullText: true, aiMetadata: true },
      include: { ...bankRelations, building: { select: { name: true } } },
      orderBy: { expiresAt: "asc" },
    }),
    prisma.document.findMany({
      where: { societyId, deletedAt: null, versionOf: null, expiresAt: { gte: now, lte: future } },
      omit: { fileUrl: true, fullText: true, aiMetadata: true },
      include: { ...bankRelations, building: { select: { name: true } } },
      orderBy: { expiresAt: "asc" },
    }),
  ]);

  const admin = await getOptionalSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "documents", permission: "read" });
  const visible = (rows: typeof expired) => rows
    .filter(doc => admin?.userId === context.userId || !isBankDocument(doc))
    .map(({ parentDocument: _parent, versions: _versions, ...doc }) => doc);
  return { expired: visible(expired), expiringSoon: visible(expiringSoon) };
}