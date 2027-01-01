"use server";

import { cookies } from "next/headers";
import { ACTIVE_SOCIETY_COOKIE } from "@/lib/active-society-cookie";

import {signaturePolicy} from "@/lib/dataroom-signature-policy";
import {externalGroups} from "@/lib/dataroom-policy";
import { roomFolder } from "@/lib/dataroom-folders";
import { suggestSection } from "@/lib/dataroom-preparation";
import { resolveShare } from "@/lib/dataroom-invitation";
import {readWorkspace} from "@/lib/dataroom-workspace";
import {checkDataroomSignature,hasDataroomTier} from "@/lib/dataroom-entitlements";
import { documentLink } from "@/lib/society-storage";

import { isBankDocument, bankSelection, bankRelations } from "@/lib/bank-document";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@/generated/prisma/client";
import type { ActionResult } from "@/actions/society";
import { createDataroomSchema, updateDataroomSchema } from "@/validations/dataroom";
import bcrypt from "bcryptjs";
import { sendDataroomDocumentAddedEmail } from "@/lib/email";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { consumeEmailQuota } from "@/lib/email-quota";
import {
  DATAROOM_ACTIVE_DOCUMENT_WHERE,
  decodeDocumentPickerCursor,
  documentsAfterCursor,
  encodeDocumentPickerCursor,
} from "@/lib/dataroom-documents";
import { getDataroomAccessStats } from "@/lib/dataroom-stats";
import { getDataroomTemplate, type DataroomChecklistItem } from "@/lib/dataroom-templates";
import {
  generateDataroomShareToken,
} from "@/lib/dataroom-share-token";
import {
  DATAROOM_REPORT_FREQUENCIES,
  MAX_DATAROOM_REPORT_RECIPIENTS,
  parseReportRecipients,
  type DataroomReportFrequency,
} from "@/lib/dataroom-reports";

// ─── Requêtes ─────────────────────────────────────────────────────────────────

export async function getDatarooms(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "documents", permission: "read" });
  if (!context) return [];

  const rooms = await prisma.dataroom.findMany({
    where: { societyId },
    omit: { shareToken: true, workspace: true, visionRules: true },
    include: {
      creator: { select: { name: true, email: true } },
      _count: { select: { documents: { where: DATAROOM_ACTIVE_DOCUMENT_WHERE }, accesses: true } },
    },
    orderBy: { createdAt: "desc" },
  });
  // Empreintes du lien de partage et du mot de passe : jamais vers le navigateur
  // (revue de sécurité du 20/12/2026).
  return rooms.map(({ password, ndaDocuSign, ...room }) => ({ ...room, docuSignEnabled: ndaDocuSign!=null, hasPassword: password !== null }));
}

export async function getDataroom(societyId: string, dataroomId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "documents", permission: "read" });
  if (!context) return null;

  const dataroom = await prisma.dataroom.findFirst({
    where: { id: dataroomId, societyId },
    omit: { shareToken: true },
    include: {
      signatures:{orderBy:{signedAt:"desc"},omit:{challengeHash:true}},
      invitations: {orderBy:{createdAt:"desc"},include:{_count:{select:{events:true}},events:{orderBy:{createdAt:"desc"},take:30}}},
      // A270 : même règle que la consultation externe (documents supprimés de la GED exclus).
      documents: {
        where: DATAROOM_ACTIVE_DOCUMENT_WHERE,
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        include: {
          document: {
            select: {
              id: true, societyId:true,
              fileName: true,
              aiSummary: true, bankRestricted: true, aiTags: true, userTags: true,
              ...bankRelations,
              fileSize: true,
              mimeType: true,
              category: true,
              description: true,
              storagePath: true, fileUrl: true,
              aiStatus: true, expiresAt:true,versionNumber:true,
              createdAt: true,
            },
          },
        },
      },
      creator: { select: { name: true, email: true } },
      // Liste affichée limitée aux 50 derniers accès ; les statistiques portent sur tout.
      accesses: {
        orderBy: { createdAt: "desc" },
        take: 50,
      },
      _count: { select: { documents: { where: DATAROOM_ACTIVE_DOCUMENT_WHERE }, accesses: true } },
    },
  });
  if (!dataroom) return null;

  // A268 : agrégats sur toute la période (count / groupBy), pas sur les 50 accès chargés.
  const stats = await getDataroomAccessStats(prisma, dataroom.id, new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));
  // Ni empreinte du lien de partage ni empreinte du mot de passe vers le navigateur.
  const { password, ndaDocuSign, ...room } = dataroom;
  return {
    ...room,
    docuSignEnabled: ndaDocuSign!=null,
    documents: room.documents?.filter(d => d.document.societyId===societyId&&!isBankDocument(d.document)).map(d => ({
      ...d, document: { ...d.document, suggestedSection:suggestSection(d.document), fileUrl: documentLink(societyId, d.document.storagePath, d.document.fileUrl), versions: undefined, parentDocument: undefined, aiSummary: undefined, aiTags: undefined, userTags: undefined },
    })),
    hasPassword: password !== null,
    accessStats: {
      totalAccesses: stats.totalAccesses,
      uniqueVisitors: stats.uniqueVisitors,
      accessesLast7Days: stats.accessesSince,
    },
  };
}

/**
 * Sélecteur « Ajouter un document » (A273) : recherche paginée chargée à l'ouverture du
 * dialogue. Société de la dataroom seulement, sans documents supprimés ni sous-versions ni
 * pièces déjà présentes ; seuls l'identifiant, le nom et la catégorie sont lus.
 * Contre-audit A273 : pagination par curseur (`createdAt` desc puis `id` desc, tri total),
 * sans décalage ni plafond — l'ancien plafond à la page 500 renvoyait en boucle les mêmes
 * pièces au-delà de 10 000. `nextCursor` est null et `hasMore` faux à la fin ; un curseur
 * illisible ne renvoie rien (jamais de retour au début).
 */
export async function searchDocumentsForDataroom(
  societyId: string,
  dataroomId: string,
  input: { query?: string; driveOnly?: boolean; cursor?: string | null; buildingIds?:string[]; lotIds?:string[]; from?:string; to?:string; category?:string },
): Promise<{
  items: Array<{ id: string; fileName: string; category: string | null }>;
  hasMore: boolean;
  nextCursor: string | null;
}> {
  const empty = { items: [], hasMore: false, nextCursor: null };
  const context = await getOptionalSocietyActionContext(societyId, { module: "documents", permission: "read" });
  if (!context) return empty;
  const room = await prisma.dataroom.findFirst({ where: { id: dataroomId, societyId }, select: { id: true } });
  if (!room) return empty;

  const pageSize = 20;
  const query = (input.query ?? "").trim().slice(0, 100);
  const cursor = input.cursor ? decodeDocumentPickerCursor(input.cursor) : null;
  if (input.cursor && !cursor) return empty;
  const rows = await prisma.document.findMany({
    where: {
      societyId,
      deletedAt: null,
      versionOf: null,
      dataroomDocuments: { none: { dataroomId } },
      ...(input.category?{category:input.category}:{}),
      ...(input.driveOnly === true ? {userTags: {has:"Drive"}} : {}),
      ...(input.from||input.to?{createdAt:{...(input.from?{gte:new Date(input.from)}:{}),...(input.to?{lte:new Date(input.to+"T23:59:59.999Z")}:{})}}:{}),
      ...(input.lotIds?.length?{OR:[{lotId:{in:input.lotIds}},{lease:{societyId,lotId:{in:input.lotIds}}}]}:input.buildingIds?.length?{OR:[{buildingId:{in:input.buildingIds}},{lot:{buildingId:{in:input.buildingIds}}},{lease:{societyId,lot:{buildingId:{in:input.buildingIds}}}}]}:{}),
      ...(query ? { fileName: { contains: query, mode: "insensitive" as const } } : {}),
      ...(cursor ? (input.lotIds?.length||input.buildingIds?.length?{AND:[documentsAfterCursor(cursor)]}:documentsAfterCursor(cursor)) : {}),
    },
    select: { id: true, ...bankSelection, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: pageSize + 1,
  });
  const page = rows.slice(0, pageSize);
  const hasMore = rows.length > pageSize;
  const last = page[page.length - 1];
  return {
    items: page.filter(doc => !isBankDocument(doc)).map(({ id, fileName, category }) => ({ id, fileName, category })),
    hasMore,
    nextCursor: hasMore && last ? encodeDocumentPickerCursor(last) : null,
  };
}

// ─── Mutations ────────────────────────────────────────────────────────────────

export async function createDataroom(
  societyId: string,
  input: {
    name: string;
    description?: string | null;
    expiresAt?: string | null;
    password?: string | null;
    recipientEmail?: string | null;
    recipientName?: string | null;
    purpose?: string | null;
    templateKey?: string | null;
    accessMode?: "LINK" | "EMAIL_REQUIRED";
    allowDownload?: boolean;
    allowPrint?: boolean;
    watermarkEnabled?: boolean;
    ndaRequired?: boolean;
    groups?: unknown;
    checklist?: unknown;
    qnaEnabled?: boolean;
    qna?: unknown;
    branding?: unknown;
    reportSettings?: unknown;
  }
): Promise<ActionResult<{ id: string; token: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });

    const parsed = createDataroomSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    if(parsed.data.ndaRequired&&!(await checkDataroomSignature(societyId)).allowed)return {success:false,error:"La signature de confidentialité nécessite la formule Business ou Enterprise."};
    const passwordHash = parsed.data.password ? await bcrypt.hash(parsed.data.password, 10) : null;

    // Lien de partage : seule l'empreinte est stockée, le jeton n'est rendu qu'ici.
    const share = generateDataroomShareToken();
    const dataroom = await prisma.dataroom.create({
      data: {
        status: "BROUILLON",
        societyId,
        createdBy: context.userId,
        shareToken: share.hash,
        name: parsed.data.name,
        description: parsed.data.description ?? null,
        expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
        password: passwordHash,
        purpose: parsed.data.purpose ?? null,
        recipientEmail: parsed.data.recipientEmail ?? null,
        recipientName: parsed.data.recipientName ?? null,
        templateKey: parsed.data.templateKey ?? null,
        accessMode: parsed.data.accessMode ?? "LINK",
        allowDownload: parsed.data.allowDownload ?? true,
        allowPrint: parsed.data.allowPrint ?? false,
        watermarkEnabled: parsed.data.watermarkEnabled ?? false,
        ndaRequired: parsed.data.ndaRequired ?? false,
        groups: parsed.data.groups === undefined ? undefined : (parsed.data.groups as Prisma.InputJsonValue),
        checklist: parsed.data.checklist === undefined ? undefined : (parsed.data.checklist as Prisma.InputJsonValue),
        qnaEnabled: parsed.data.qnaEnabled ?? false,
        qna: parsed.data.qna === undefined ? undefined : (parsed.data.qna as Prisma.InputJsonValue),
        branding: parsed.data.branding === undefined ? undefined : (parsed.data.branding as Prisma.InputJsonValue),
        reportSettings: parsed.data.reportSettings === undefined ? undefined : (parsed.data.reportSettings as Prisma.InputJsonValue),
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Dataroom",
      entityId: dataroom.id,
      details: { name: dataroom.name },
    });

    revalidatePath("/dataroom");
    return { success: true, data: { id: dataroom.id, token: share.token } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createDataroom]", error);
    return { success: false, error: "Erreur lors de la création" };
  }
}

/**
 * Renouvelle le lien de partage public (revue de sécurité du 20/12/2026) : nouveau jeton
 * de 256 bits, seule son empreinte est enregistrée, l'ancien lien cesse aussitôt de
 * fonctionner. Le lien n'est rendu qu'ici (et à la création). Écriture conditionnée à
 * l'empreinte lue : deux renouvellements simultanés n'en valident qu'un.
 */
export async function renewDataroomShareLink(
  societyId: string,
  dataroomId: string,
): Promise<ActionResult<{ token: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
    const room = await prisma.dataroom.findFirst({
      where: { id: dataroomId, societyId },
      select: { id: true, shareToken: true, status: true, password: true, expiresAt: true },
    });
    if (!room) return { success: false, error: "Dataroom introuvable" };

    if (room.status !== "ACTIF" || !room.password || !room.expiresAt || room.expiresAt <= new Date()) {
      return { success: false, error: "Activez la data room avec un mot de passe et une échéance future." };
    }
    const share = generateDataroomShareToken();
    const { count } = await prisma.dataroom.updateMany({
      where: { id: room.id, societyId, shareToken: room.shareToken, status: "ACTIF", password: room.password, expiresAt: { gt: new Date() } },
      data: { shareToken: share.hash },
    });
    if (count !== 1) {
      return { success: false, error: "Le lien a été renouvelé entre-temps : rechargez la page." };
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Dataroom",
      entityId: room.id,
      details: { event: "RENEW_SHARE_LINK" },
    });
    revalidatePath(`/dataroom/${room.id}`);
    return { success: true, data: { token: share.token } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[renewDataroomShareLink]", error);
    return { success: false, error: "Erreur lors du renouvellement du lien" };
  }
}

function auditDetailsWithoutPassword<T extends { password?: string | null }>(data: T) {
  const { password, ...rest } = data;
  if (password === undefined) return rest;
  return { ...rest, passwordChange: password ? "défini" : "retiré" };
}

export async function updateDataroom(
  societyId: string,
  dataroomId: string,
  input: {
    name?: string;
    description?: string | null;
    expiresAt?: string | null;
    password?: string | null;
    purpose?: string | null;
    recipientEmail?: string | null;
    recipientName?: string | null;
    status?: "BROUILLON" | "ACTIF" | "ARCHIVE";
    templateKey?: string | null;
    accessMode?: "LINK" | "EMAIL_REQUIRED";
    allowDownload?: boolean;
    allowPrint?: boolean;
    watermarkEnabled?: boolean;
    ndaRequired?: boolean;
    groups?: unknown;
    checklist?: unknown;
    qnaEnabled?: boolean;
    qna?: unknown;
    branding?: unknown;
    reportSettings?: unknown;
  }
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });

    const parsed = updateDataroomSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const dr = await prisma.dataroom.findFirst({ where: { id: dataroomId, societyId } });
    if (!dr) return { success: false, error: "Dataroom introuvable" };

    if(parsed.data.ndaRequired&&!dr.ndaRequired&&!(await checkDataroomSignature(societyId)).allowed)return {success:false,error:"La signature de confidentialité nécessite la formule Business ou Enterprise."};
    if (parsed.data.qna !== undefined) {
      return { success: false, error: "Utilisez les actions dédiées aux questions et réponses." };
    }
    // A269 : la checklist se met à jour élément par élément (setDataroomChecklistItem).
    if (parsed.data.checklist !== undefined) {
      return { success: false, error: "Utilisez l’action dédiée à la checklist." };
    }
    // A267 : les réglages de rapport passent par updateDataroomReportSettings (fusion JSON
    // qui préserve la date du dernier envoi).
    if (parsed.data.reportSettings !== undefined) {
      return { success: false, error: "Utilisez l’action dédiée aux rapports programmés." };
    }
    const expiry = parsed.data.expiresAt === undefined ? dr.expiresAt
      : parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null;
    const protectedRoom = parsed.data.password === undefined ? dr.password : parsed.data.password;
    if ((parsed.data.status ?? dr.status) === "ACTIF" && (!protectedRoom || !expiry || !(expiry > new Date()))) {
      return { success: false, error: "Mot de passe et date d’expiration future obligatoires avant activation." };
    }

    // Handle password: empty string = remove password, non-empty = set new hash, undefined = don't change
    let passwordHashUpdate: { password: string | null } | undefined;
    if (parsed.data.password !== undefined) {
      passwordHashUpdate = {
        password: parsed.data.password ? await bcrypt.hash(parsed.data.password, 10) : null,
      };
    }

    await prisma.dataroom.update({
      where: {
        id: dataroomId, societyId, updatedAt: dr.updatedAt,
        ...(parsed.data.status === "ACTIF" && parsed.data.expiresAt === undefined
          ? { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }
          : {}),
      },
      data: {
        ...(parsed.data.name !== undefined && { name: parsed.data.name }),
        ...(parsed.data.description !== undefined && { description: parsed.data.description }),
        ...(parsed.data.status !== undefined && { status: parsed.data.status }),
        ...(parsed.data.purpose !== undefined && { purpose: parsed.data.purpose }),
        ...(parsed.data.recipientEmail !== undefined && { recipientEmail: parsed.data.recipientEmail }),
        ...(parsed.data.recipientName !== undefined && { recipientName: parsed.data.recipientName }),
        ...(parsed.data.templateKey !== undefined && { templateKey: parsed.data.templateKey }),
        ...(parsed.data.accessMode !== undefined && { accessMode: parsed.data.accessMode }),
        ...(parsed.data.allowDownload !== undefined && { allowDownload: parsed.data.allowDownload }),
        ...(parsed.data.allowPrint !== undefined && { allowPrint: parsed.data.allowPrint }),
        ...(parsed.data.watermarkEnabled !== undefined && { watermarkEnabled: parsed.data.watermarkEnabled }),
        ...(parsed.data.ndaRequired !== undefined && { ndaRequired: parsed.data.ndaRequired }),
        ...(parsed.data.groups !== undefined && { groups: parsed.data.groups as Prisma.InputJsonValue }),
        ...(parsed.data.qnaEnabled !== undefined && { qnaEnabled: parsed.data.qnaEnabled }),
        ...(parsed.data.branding !== undefined && { branding: parsed.data.branding as Prisma.InputJsonValue }),
        ...(passwordHashUpdate !== undefined && passwordHashUpdate),
        expiresAt:
          parsed.data.expiresAt !== undefined
            ? parsed.data.expiresAt
              ? new Date(parsed.data.expiresAt)
              : null
            : undefined,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Dataroom",
      entityId: dataroomId,
      // Jamais le mot de passe en clair dans le journal : seulement le fait
      // qu'il a été défini ou retiré.
      details: auditDetailsWithoutPassword(parsed.data),
    });

    revalidatePath("/dataroom");
    revalidatePath(`/dataroom/${dataroomId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateDataroom]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function deleteDataroom(societyId: string, dataroomId: string): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "delete" });

    const dr = await prisma.dataroom.findFirst({ where: { id: dataroomId, societyId } });
    if (!dr) return { success: false, error: "Dataroom introuvable" };

    const removed=await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE id=${dataroomId} AND "societyId"=${societyId} FOR UPDATE`;
      if(await tx.dataroomSignature.findFirst({where:{dataroomId},select:{id:true}}))return false;
      await tx.dataroom.delete({ where: { id: dataroomId } });
      return true;
    });
    if(!removed)return {success:false,error:"Cette dataroom contient des accords signés. Archivez-la pour préserver les justificatifs."};

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Dataroom",
      entityId: dataroomId,
      details: { name: dr.name },
    });

    revalidatePath("/dataroom");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteDataroom]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

// Verrou commun aux mutations dépendant d'une lecture préalable.
// Les autres datarooms restent disponibles pendant la transaction.
async function lockRoom(tx: Prisma.TransactionClient, societyId: string, dataroomId: string) {
  await tx.$queryRaw`SELECT id FROM "Dataroom"
    WHERE id = ${dataroomId} AND "societyId" = ${societyId} FOR UPDATE`;
  return tx.dataroom.findFirst({
    where: { id: dataroomId, societyId },
    include: { society: { select: { name: true } } },
  });
}

export async function addDocumentToDataroom(
  societyId: string,
  dataroomId: string,
  documentId: string
) {
  return addDocumentsToDataroom(societyId, dataroomId, [documentId]);
}

export async function addDocumentsToDataroom(
  societyId: string,
  dataroomId: string,
  documentIds: string[],
  prepareHidden = false,
  folder?: string
): Promise<ActionResult<{ added: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
    if (!societyId || (await cookies()).get(ACTIVE_SOCIETY_COOKIE)?.value !== societyId) {
      return { success: false, error: "Société active différente ou absente. Actualisez la page avant de réessayer." };
    }
    const ids = [...new Set(documentIds.filter((id) => typeof id === "string" && id.length > 0))];
    if (!ids.length) return { success: false, error: "Aucun document sélectionné" };
    if (ids.length > 500) return { success: false, error: "500 documents au plus par ajout" };

    const result = await prisma.$transaction(async (tx) => {
      const room = await lockRoom(tx, societyId, dataroomId);
      if (!room) return { error: "Dataroom introuvable" };
      if (room.expiresAt && room.expiresAt <= new Date()) {
        return { error: "Modifiez la date d’expiration avant d’ajouter des documents." };
      }
      const docs = await tx.document.findMany({
        where: { id: { in: ids }, societyId, deletedAt: null },
        select: { id: true, ...bankSelection },
      });
      if (docs.some(isBankDocument)) return { error: "Pièce bancaire non partageable" };
      if (docs.length !== ids.length) return { error: "Document introuvable" };

      const last = await tx.dataroomDocument.findFirst({
        where: { dataroomId }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true },
      });
      const first = (last?.sortOrder ?? -1) + 1;
      const section = typeof folder === "string" ? roomFolder(folder) : null;
      if (folder !== undefined && (!section || !prepareHidden)) return {error:"Chemin de dossier invalide"};
      // Éviter la diffusion immédiate ou l’envoi du nom avant validation des droits.
      const hidden = prepareHidden || room.visionRules != null;
      const inserted = await tx.dataroomDocument.createManyAndReturn({
        data: ids.map((documentId, i) => ({
          dataroomId, documentId, sortOrder: first + i,
          ...(hidden ? { accessLevel:"HIDDEN", section:section ?? suggestSection(docs.find(d=>d.id===documentId)!) } : {}),
        })),
        skipDuplicates: true,
        select: { documentId: true, sortOrder: true },
      });
      const byId = new Map(docs.map((d) => [d.id, d.fileName]));
      const names = inserted.sort((a, b) => a.sortOrder - b.sortOrder).map(d => byId.get(d.documentId)!);
      const count = await tx.dataroomDocument.count({ where: { dataroomId, ...DATAROOM_ACTIVE_DOCUMENT_WHERE } });
      return { room, names, count };
    });
    if (!result.room) return { success: false, error: result.error };

    const { room, names, count } = result;
    if (!prepareHidden && room.visionRules == null && !room.invitationsOnly && names.length && room.status === "ACTIF" && room.recipientEmail &&
        (!room.expiresAt || room.expiresAt > new Date())) {
      try {
        if (!(await consumeEmailQuota(societyId))) {
          const user = await prisma.user.findUnique({
            where: { id: context.userId }, select: { name: true, email: true },
          });
          const delivery = await sendDataroomDocumentAddedEmail({
            to: room.recipientEmail,
            recipientName: room.recipientName,
            dataroomName: room.name,
            documentName: names.length <= 3 ? names.join(", ") : `${names.length} documents`,
            documentCount: count,
            // Pas de lien : seule l'empreinte du jeton est conservée (revue de sécurité
            // du 20/12/2026) ; le destinataire utilise le lien qui lui a été transmis.
            societyName: room.society.name,
            sharedByName: user?.name ?? null,
            sharedByEmail: user?.email ?? null,
          });
          if (!delivery.success) console.error("[dataroom] notification refusée", delivery.error);
        }
      } catch (error) {
        console.error("[dataroom] notification impossible", error);
      }
    }
    revalidatePath(`/dataroom/${dataroomId}`);
    return { success: true, data: { added: names.length } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError || error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[addDocumentsToDataroom]", error);
    return { success: false, error: "Erreur lors de l'ajout" };
  }
}

export async function removeDocumentFromDataroom(
  societyId: string,
  dataroomId: string,
  documentId: string
): Promise<ActionResult> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "delete" });

    const dr = await prisma.dataroom.findFirst({ where: { id: dataroomId, societyId } });
    if (!dr) return { success: false, error: "Dataroom introuvable" };

    await prisma.dataroomDocument.deleteMany({ where: { dataroomId, documentId } });

    revalidatePath(`/dataroom/${dataroomId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[removeDocumentFromDataroom]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

export async function updateDataroomDocumentSettings(
  societyId: string,
  dataroomId: string,
  documentId: string,
  input: {
    accessLevel?: "INHERIT" | "VISIBLE" | "HIDDEN";
    allowDownload?: boolean | null;
    watermarkEnabled?: boolean | null;
    visibleToGroups?: unknown;
    section?: string | null;
  }
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });

    const dr = await prisma.dataroom.findFirst({ where: { id: dataroomId, societyId } });
    if (!dr) return { success: false, error: "Dataroom introuvable" };

    const preserveFolder = dr.visionRules != null && input.section !== undefined && input.accessLevel !== "HIDDEN";
    const updated = await prisma.dataroomDocument.updateMany({
      where: { dataroomId, documentId, ...(preserveFolder && { section: input.section }) },
      data: {
        ...(input.accessLevel !== undefined && { accessLevel: input.accessLevel }),
        ...(input.allowDownload !== undefined && { allowDownload: input.allowDownload }),
        ...(input.watermarkEnabled !== undefined && { watermarkEnabled: input.watermarkEnabled }),
        ...(input.visibleToGroups !== undefined && { visibleToGroups: input.visibleToGroups as Prisma.InputJsonValue }),
        ...(input.section !== undefined && { section: input.section }),
      },
    });

    if (preserveFolder && updated.count === 0)
      return { success: false, error: "Masquez la pièce lors du changement de dossier, puis vérifiez les droits avant de la publier." };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "DataroomDocument",
      entityId: documentId,
      details: { dataroomId, ...input },
    });

    revalidatePath(`/dataroom/${dataroomId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateDataroomDocumentSettings]", error);
    return { success: false, error: "Erreur lors de la mise à jour du document" };
  }
}

type DataroomQuestion = {
  invitationId?:string; owner?:string; internalNote?:string;
  id: string;
  category: string;
  question: string;
  askedBy: string;
  askedAt: string;
  status: "OUVERTE" | "REPONDUE" | "CLOTUREE";
  answer?: string;
  answeredBy?: string;
  answeredAt?: string;
};

function readQna(value: unknown): DataroomQuestion[] {
  return Array.isArray(value) ? value as DataroomQuestion[] : [];
}

export async function addDataroomQuestion(
  societyId: string,
  dataroomId: string,
  input: { question: string; category?: string; askedBy?: string; invitationId?:string }
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
    const question = input.question.trim();
    if (question.length < 3) return { success: false, error: "Question trop courte" };

    const error = await prisma.$transaction(async (tx) => {
      const dr = await lockRoom(tx, societyId, dataroomId);
      if (!dr) return "Dataroom introuvable";
      const qna = readQna(dr.qna);
      if(input.invitationId){
        const invite=await tx.dataroomInvitation.findFirst({where:{id:input.invitationId,dataroomId,revokedAt:null,expiresAt:{gt:new Date()}}});
        if(!dr.qnaEnabled||!invite||!externalGroups(dr).some(g=>g.id===invite.groupId&&g.permission==="CONTRIBUTE"))return "Activez les échanges et sélectionnez un contributeur actif.";
      }
      const next: DataroomQuestion[] = [
        {
          id: `q_${randomUUID()}`,
          ...(input.invitationId?{invitationId:input.invitationId}:{}),
          category: input.category?.trim() || "Général",
          question,
          askedBy: input.askedBy?.trim() || "Interne",
          askedAt: new Date().toISOString(),
          status: "OUVERTE",
        },
        ...qna,
      ];

      await tx.dataroom.update({
        where: { id: dataroomId },
        data: { qna: next as Prisma.InputJsonValue },
      });
      return null;
    });
    if (error) return { success: false, error };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "DataroomQuestion",
      entityId: dataroomId,
      details: { question },
    });

    revalidatePath(`/dataroom/${dataroomId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[addDataroomQuestion]", error);
    return { success: false, error: "Erreur lors de l'ajout de la question" };
  }
}

export async function trackRoomQuestion(societyId:string,dataroomId:string,questionId:string,owner:string,note:string,closed:boolean){
  await requireSocietyActionContext(societyId,{minRole:"GESTIONNAIRE",module:"documents",permission:"write"});
  await prisma.$transaction(async tx=>{
    const room=await lockRoom(tx,societyId,dataroomId);
    if(!room)throw Error("Dossier indisponible");
    const questions=readQna(room.qna);
    const target=questions.find(q=>q.id===questionId);
    if(!target)throw Error("Question introuvable");
    target.owner=owner.trim().slice(0,100);
    target.internalNote=note.trim().slice(0,1500);
    target.status=closed?"CLOTUREE":target.answer?"REPONDUE":"OUVERTE";
    await tx.dataroom.update({where:{id:dataroomId,societyId},data:{qna:questions as Prisma.InputJsonValue}});
  });
  revalidatePath("/dataroom/"+dataroomId);
}

export async function answerDataroomQuestion(
  societyId: string,
  dataroomId: string,
  questionId: string,
  answer: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
    const user = await prisma.user.findUnique({
      where: { id: context.userId }, select: { name: true, email: true },
    });
    const cleanAnswer = answer.trim();
    if (cleanAnswer.length < 2) return { success: false, error: "Réponse trop courte" };

    const error = await prisma.$transaction(async (tx) => {
      const dr = await lockRoom(tx, societyId, dataroomId);
      if (!dr) return "Dataroom introuvable";
      const qna = readQna(dr.qna);
      if (!qna.some(item => item.id === questionId)) return "Question introuvable";
      const next = qna.map((item) => item.id === questionId
        ? {
          ...item,
          status: "REPONDUE" as const,
          answer: cleanAnswer,
          answeredBy: user?.name ?? user?.email ?? "Utilisateur",
          answeredAt: new Date().toISOString(),
        }
        : item);

      await tx.dataroom.update({
        where: { id: dataroomId },
        data: { qna: next as Prisma.InputJsonValue },
      });
      return null;
    });
    if (error) return { success: false, error };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "DataroomQuestion",
      entityId: questionId,
      details: { action: "answer" },
    });

    revalidatePath(`/dataroom/${dataroomId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[answerDataroomQuestion]", error);
    return { success: false, error: "Erreur lors de la réponse" };
  }
}


/**
 * A269 : coche ou décoche UN élément de la checklist, sous verrou de la ligne Dataroom.
 * La valeur est explicite (pas une bascule) : deux utilisateurs qui cochent des éléments
 * différents, ou le même, ne s'écrasent plus. Renvoie la checklist à jour.
 */
export async function setDataroomChecklistItem(
  societyId: string,
  dataroomId: string,
  itemId: string,
  done: boolean,
): Promise<ActionResult<{ checklist: DataroomChecklistItem[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
    if (typeof itemId !== "string" || !itemId || typeof done !== "boolean") {
      return { success: false, error: "Élément invalide" };
    }

    const result = await prisma.$transaction(async (tx) => {
      const dr = await lockRoom(tx, societyId, dataroomId);
      if (!dr) return { error: "Dataroom introuvable" };
      const current: DataroomChecklistItem[] = Array.isArray(dr.checklist)
        ? dr.checklist as DataroomChecklistItem[]
        : getDataroomTemplate(dr.templateKey).checklist;
      if (!current.some((item) => item.id === itemId)) {
        return { error: "Élément introuvable : la checklist a été modifiée, rechargez la page." };
      }
      const next = current.map((item) => item.id === itemId ? { ...item, done } : item);
      await tx.dataroom.update({
        where: { id: dataroomId },
        data: { checklist: next as Prisma.InputJsonValue },
      });
      return { checklist: next };
    });
    if (!result.checklist) return { success: false, error: result.error };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Dataroom",
      entityId: dataroomId,
      details: { checklistItem: itemId, done },
    });
    revalidatePath(`/dataroom/${dataroomId}`);
    return { success: true, data: { checklist: result.checklist } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError || error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[setDataroomChecklistItem]", error);
    return { success: false, error: "Erreur lors de la mise à jour de la checklist" };
  }
}

/**
 * A267 : réglages des rapports de consultation programmés. Fusion JSON atomique (`||`) :
 * `lastSentAt` / `lastSentPeriod`, posés par la tâche d'envoi, sont conservés.
 */
export async function updateDataroomReportSettings(
  societyId: string,
  dataroomId: string,
  input: { enabled: boolean; frequency: DataroomReportFrequency; recipients: string },
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });
    if (typeof input?.enabled !== "boolean" || !DATAROOM_REPORT_FREQUENCIES.includes(input.frequency)) {
      return { success: false, error: "Réglages invalides" };
    }
    const { emails, invalid } = parseReportRecipients(typeof input.recipients === "string" ? input.recipients : "");
    if (invalid.length) return { success: false, error: `Adresse invalide : ${invalid.slice(0, 3).join(", ")}` };
    if (emails.length > MAX_DATAROOM_REPORT_RECIPIENTS) {
      return { success: false, error: `${MAX_DATAROOM_REPORT_RECIPIENTS} destinataires au plus` };
    }
    if (input.enabled && emails.length === 0) {
      return { success: false, error: "Indiquez au moins un destinataire pour activer l’envoi." };
    }

    const dr = await prisma.dataroom.findFirst({ where: { id: dataroomId, societyId }, select: { id: true } });
    if (!dr) return { success: false, error: "Dataroom introuvable" };

    const recipients = emails.join(", ");
    await prisma.$executeRaw`UPDATE "Dataroom"
      SET "reportSettings" = COALESCE("reportSettings", '{}'::jsonb)
        || jsonb_build_object('enabled', ${input.enabled}::boolean, 'frequency', ${input.frequency}::text, 'recipients', ${recipients}::text),
        "updatedAt" = NOW()
      WHERE id = ${dataroomId} AND "societyId" = ${societyId}`;

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Dataroom",
      entityId: dataroomId,
      details: { reportSettings: { enabled: input.enabled, frequency: input.frequency, recipients: emails.length } },
    });
    revalidatePath(`/dataroom/${dataroomId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError || error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[updateDataroomReportSettings]", error);
    return { success: false, error: "Erreur lors de l’enregistrement des rapports" };
  }
}

// --- Fonctions complementaires ---

export async function getDataroomsForDocument(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "documents", permission: "read" });
  if (!context) return [];

  return prisma.dataroom.findMany({
    where: { societyId, status: "ACTIF", password: { not: null }, expiresAt: { gt: new Date() } },
    select: { id: true, name: true, status: true },
    orderBy: { name: "asc" },
  });
}

export async function activateDataroom(
  societyId: string,
  dataroomId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });

    const dr = await prisma.dataroom.findFirst({ where: { id: dataroomId, societyId } });
    if (!dr) return { success: false, error: "Dataroom introuvable" };

    if (!dr.password || !dr.expiresAt || !(dr.expiresAt > new Date())) {
      return { success: false, error: "Mot de passe et date d’expiration future obligatoires avant activation." };
    }

    await prisma.dataroom.update({
      where: { id: dataroomId, societyId, updatedAt: dr.updatedAt, password: { not: null }, expiresAt: { gt: new Date() } },
      data: { status: "ACTIF" },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Dataroom",
      entityId: dataroomId,
      details: { action: "activate" },
    });

    revalidatePath("/dataroom");
    revalidatePath("/dataroom/" + dataroomId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[activateDataroom]", error);
    return { success: false, error: "Erreur lors de l'activation" };
  }
}

export async function archiveDataroom(
  societyId: string,
  dataroomId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });

    const dr = await prisma.dataroom.findFirst({ where: { id: dataroomId, societyId } });
    if (!dr) return { success: false, error: "Dataroom introuvable" };

    await prisma.dataroom.update({
      where: { id: dataroomId },
      data: { status: "ARCHIVE" },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Dataroom",
      entityId: dataroomId,
      details: { action: "archive" },
    });

    revalidatePath("/dataroom");
    revalidatePath("/dataroom/" + dataroomId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[archiveDataroom]", error);
    return { success: false, error: "Erreur lors de l'archivage" };
  }
}

export async function reorderDocument(
  societyId: string,
  dataroomId: string,
  documentId: string,
  direction: "up" | "down"
): Promise<ActionResult> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "write" });

    const error = await prisma.$transaction(async (tx) => {
      const room = await lockRoom(tx, societyId, dataroomId);
      if (!room) return "Dataroom introuvable";
      const docs = await tx.dataroomDocument.findMany({
        where: { dataroomId },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        select: { id: true, documentId: true, sortOrder: true },
      });
      const idx = docs.findIndex(d => d.documentId === documentId);
      if (idx < 0) return "Document introuvable";
      const target = idx + (direction === "up" ? -1 : 1);
      if (target < 0 || target >= docs.length) return null;

      // Conserver les trous et corriger les anciennes égalités au passage.
      const positions: number[] = [];
      for (const doc of docs) {
        positions.push(Math.max(doc.sortOrder, (positions.at(-1) ?? -1) + 1));
      }
      [docs[idx], docs[target]] = [docs[target], docs[idx]];
      for (const [i, doc] of docs.entries()) {
        if (doc.sortOrder !== positions[i]) {
          await tx.dataroomDocument.update({
            where: { id: doc.id }, data: { sortOrder: positions[i] },
          });
        }
      }
      return null;
    });
    if (error) return { success: false, error };

    revalidatePath(`/dataroom/${dataroomId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[reorderDocument]", error);
    return { success: false, error: "Erreur lors de la réorganisation" };
  }
}

/** Retourne les métadonnées publiques d'une dataroom (sans incrémenter le compteur). */
export async function getDataroomMeta(token: string) {
  const share = await resolveShare(token);
  if (!share) return null;
  const dataroom = await prisma.dataroom.findUnique({
    where: share.where,
    select: {
      groups: true, templateKey: true, invitationsOnly: true, expiresAt: true,
      status: true, password: true, accessMode: true, ndaRequired: true,
      ndaDocuSign: true, workspace: true, societyId: true,
    },
  });
  if (!dataroom?.password || !dataroom.expiresAt || dataroom.status !== "ACTIF") return null;
  if (new Date(dataroom.expiresAt) <= new Date()) return null;
  if (!share.invite && dataroom.invitationsOnly) return null;
  if (share.invite && !externalGroups(dataroom).some(g => g.id === share.invite?.groupId)) return null;

  const config = signaturePolicy(dataroom.ndaDocuSign,share.invite?.groupId);
  if(config==="blocked")return null;
  return {
    hasPassword: true,
    accessMode: dataroom.ndaRequired || share.invite ? "EMAIL_REQUIRED" : dataroom.accessMode,
    ndaRequired: !config && dataroom.ndaRequired,
    ...(config ? { docuSign: true } : {}),
    ...(dataroom.workspace && await hasDataroomTier(dataroom.societyId, "ENTERPRISE")
      ? { english: readWorkspace(dataroom.workspace).presentation.language === "en" } : {}),
  };
}
